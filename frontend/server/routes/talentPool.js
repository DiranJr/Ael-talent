/**
 * A&L Talent — Rotas do Banco de Talentos, Candidaturas & Portal do Candidato
 *
 * Arquitetura de Autenticação Hardened & Helpers Centralizados
 */

import express from 'express'
import {
  categoryKey,
  fitsExtraFieldValue,
  MAX_ITEM_LENGTH,
  MAX_LIST_ITEMS,
  parseCnh,
  parseList,
  serializeList,
} from '../../src/utils/categories.js'
import { educationFilterKeywords, educationFilterValues, sanitizeEducations } from '../../src/utils/educationLevels.js'
import {
  EXPERIENCE_FILTER_NOT_INFORMED,
  experienceValidationError,
  isNoExperienceDeclared,
  NO_EXPERIENCE_VALUE,
  parseExperiencesInput,
  parseNoExperienceFlag,
  sanitizeExperiences,
} from '../../src/utils/experiences.js'
import { candidateAuth, getCandidateSessionError } from '../auth/candidateAuth.js'
import { dummyPasswordVerify, hashPassword, validatePasswordPolicy, verifyPassword } from '../auth/password.js'
import {
  authLimiter,
  candidateLoginLimiter,
  emailCooldownLimiter,
  passwordResetLimiter,
  registrationLimiter,
  resetCodeLimiter,
} from '../auth/rateLimit.js'
import { generateResetToken, hashResetToken, signCandidateToken, verifyCandidateToken } from '../auth/tokens.js'
import { getDb } from '../db.js'
import { sendFirstAccessEmail, sendPasswordResetEmail } from '../email/index.js'

import {
  formatCandidateProfile,
  formatWhatsAppUrl,
  getCandidateExtraFields,
  isCandidateOwnAttachment,
  isJobPublished,
  photoUrl,
  STATUS_MAP,
  saveCandidateAttachment,
  saveCandidateExtraField,
  saveCandidatePhoto,
  sendError,
  sendSuccess,
  textFields,
} from '../helpers.js'
import { talentPoolRegistrationUpload, upload, validateUploadedFile } from '../upload.js'
import { adminAuth } from './admin.js'
import { getInterestAreas } from './jobs.js'

const router = express.Router()

// Validade do código de verificação enviado por e-mail (o mesmo prazo informado no e-mail)
const RESET_CODE_TTL_MINUTES = 15

// Helper: normaliza campo de múltipla escolha recebido como texto ("A; B") ou chave repetida.
// Retorna { items } — lista vazia quando o campo não foi enviado — ou { error } em PT-BR.
function readMultiValueField(value, label) {
  const parts = value === undefined || value === null ? [] : [value].flat()
  if (parts.some((part) => typeof part !== 'string')) {
    return { error: `Formato inválido para o campo ${label}.` }
  }

  // Barra textos gigantes antes de processá-los (o processamento bloquearia a API inteira)
  const rawLength = parts.reduce((total, part) => total + part.length, 0)
  if (parts.length > MAX_LIST_ITEMS || rawLength > MAX_LIST_ITEMS * (MAX_ITEM_LENGTH + 2)) {
    return { error: `O campo ${label} excede o tamanho permitido.` }
  }

  const items = parseList(parts)
  if (items.length > MAX_LIST_ITEMS) {
    return { error: `Selecione no máximo ${MAX_LIST_ITEMS} opções em ${label}.` }
  }
  if (items.some((item) => item.length > MAX_ITEM_LENGTH)) {
    return { error: `Cada opção de ${label} deve ter no máximo ${MAX_ITEM_LENGTH} caracteres.` }
  }
  return { items }
}

// Campos extras que o próprio candidato preenche no portal (os demais são do RH/OpenCATS)
const CANDIDATE_VISIBLE_EXTRA_FIELDS = new Set([
  'Area de Interesse',
  'Cargo Desejado',
  'Disponibilidade para Viagens',
  'CNH',
  'Escolaridade',
  'Curso',
  'Instituicao de Ensino',
  'Ano de Conclusao',
  'Tempo de Experiencia',
  'Ultimo Cargo',
  'Formacao Academica',
  'Historico Profissional',
  'Consentimento LGPD',
])

/**
 * Formata o perfil do candidato.
 * - forStaff (painel do RH): perfil completo, com anexos e o histórico de atividades
 *   (observações do RH e pedidos LGPD de exclusão).
 * - candidato (padrão): só os próprios dados; sem campos extras internos, sem anexos
 *   do RH, sem nome de arquivo em disco e sem o histórico de atividades.
 */
async function getFormattedCandidate(db, candidateId, { forStaff = false } = {}) {
  const [candRows] = await db.query('SELECT * FROM candidate WHERE candidate_id = ?', [candidateId])
  if (!candRows.length) return null
  const c = candRows[0]

  const extras = await getCandidateExtraFields(db, candidateId, false)

  // Candidaturas
  const [apps] = await db.query(
    `SELECT
      cj.candidate_joborder_id,
      cj.joborder_id,
      cj.status AS status_code,
      cj.date_created AS applied_at,
      j.title AS job_title,
      j.city AS job_city,
      j.state AS job_state,
      d.name AS department_name,
      cjs.short_description AS status_label
     FROM candidate_joborder cj
     JOIN joborder j ON j.joborder_id = cj.joborder_id
     LEFT JOIN company_department d ON d.company_department_id = j.company_department_id
     LEFT JOIN candidate_joborder_status cjs ON cjs.candidate_joborder_status_id = cj.status
     WHERE cj.candidate_id = ?
     ORDER BY cj.date_created DESC`,
    [candidateId]
  )

  const [attachments] = await db.query(
    `SELECT attachment_id, title, original_filename, stored_filename, directory_name, content_type, resume, file_size_kb, date_created
     FROM attachment
     WHERE data_item_type = 100 AND data_item_id = ?
     ORDER BY date_created DESC`,
    [candidateId]
  )

  if (forStaff) {
    const [activities] = await db.query(
      `SELECT activity_id, notes, date_created
       FROM activity
       WHERE data_item_type = 100 AND data_item_id = ?
       ORDER BY date_created DESC LIMIT 20`,
      [candidateId]
    )
    return formatCandidateProfile(c, extras, apps, attachments, activities)
  }

  const profile = formatCandidateProfile(
    c,
    extras,
    apps,
    attachments.filter((a) => isCandidateOwnAttachment(a))
  )
  profile.extra_fields = Object.fromEntries(
    Object.entries(extras).filter(([name]) => CANDIDATE_VISIBLE_EXTRA_FIELDS.has(name))
  )
  profile.attachments = profile.attachments.map(({ stored_filename: _stored, directory_name: _dir, ...rest }) => rest)
  return profile
}

// ============================================================================
// 1. LOOKUP DE STATUS DE CADASTRO POR E-MAIL (Verificação de Disponibilidade)
// ============================================================================
router.get('/lookup', textFields('email'), async (req, res) => {
  try {
    const { email } = req.query
    if (!email?.trim()) {
      return sendError(res, 'E-mail é obrigatório.', 400)
    }

    const cleanEmail = email.trim().toLowerCase()
    const db = await getDb()
    const [cand] = await db.query('SELECT candidate_id FROM candidate WHERE email1 = ? OR email2 = ? LIMIT 1', [
      cleanEmail,
      cleanEmail,
    ])

    return res.json({
      status: 'ok',
      exists: cand.length > 0,
    })
  } catch (err) {
    console.error('Erro no lookup do candidato:', err)
    return sendError(res, 'Erro ao verificar e-mail.', 500)
  }
})

// ============================================================================
// 2. LOGIN DO CANDIDATO (candidate_auth + Proteção contra Força Bruta & Lockout)
// ============================================================================
router.post('/login', candidateLoginLimiter, textFields('email', 'password'), async (req, res) => {
  try {
    const { email, password } = req.body
    if (!email?.trim()) {
      return sendError(res, 'Informe seu e-mail.', 400)
    }

    const db = await getDb()
    const cleanEmail = email.trim().toLowerCase()

    const [candRows] = await db.query(
      'SELECT candidate_id, first_name, last_name, email1 FROM candidate WHERE (email1 = ? OR email2 = ?) AND is_active = 1 LIMIT 1',
      [cleanEmail, cleanEmail]
    )

    // Mitigação de enumeração de contas por tempo de resposta
    if (!candRows.length) {
      dummyPasswordVerify()
      return sendError(res, 'E-mail ou senha inválidos.', 401)
    }

    const c = candRows[0]
    const [authRows] = await db.query(
      `SELECT id, password_hash, failed_attempts, locked_until,
              (locked_until IS NOT NULL AND locked_until > NOW()) AS is_locked,
              GREATEST(0, TIMESTAMPDIFF(SECOND, NOW(), locked_until)) AS lock_remaining_s
       FROM candidate_auth WHERE candidate_id = ? LIMIT 1`,
      [c.candidate_id]
    )

    // Primeiro acesso (sem senha configurada no candidate_auth)
    // NÃO cria hash automaticamente aqui para evitar sequestro de conta
    if (!authRows.length || !authRows[0].password_hash) {
      return res.json({
        first_access: true,
        message: 'Primeiro acesso detectado. Solicite a ativação da sua conta.',
      })
    }

    const auth = authRows[0]

    // Verificação de bloqueio por tentativas consecutivas (Lockout de 15 minutos)
    // Comparação feita no SQL (locked_until é gravado com NOW() do banco, que pode
    // estar em outro fuso que o da API)
    if (Number(auth.is_locked)) {
      const remainingMin = Math.max(1, Math.ceil(Number(auth.lock_remaining_s) / 60))
      return sendError(
        res,
        `Conta temporariamente bloqueada por excesso de tentativas. Tente novamente em ${remainingMin} minuto(s).`,
        423
      )
    }

    if (!password?.trim()) {
      return sendError(res, 'Informe sua senha de acesso.', 400)
    }

    // As senhas são gravadas sem espaços nas pontas (hashPassword(password.trim())): aceita a digitada como foi
    // e também sem os espaços, para quem criou a senha com espaço no início ou no fim
    const passwordMatch =
      verifyPassword(password, auth.password_hash) ||
      (password.trim() !== password && verifyPassword(password.trim(), auth.password_hash))

    if (!passwordMatch) {
      // Bloqueio já vencido zera a contagem: sem isso, um erro a cada 15 min manteria a conta travada
      const previousFailures = auth.locked_until ? 0 : auth.failed_attempts || 0
      const failedAttempts = previousFailures + 1
      let lockSql = 'failed_attempts = ?, locked_until = NULL'
      const lockParams = [failedAttempts]

      // Bloqueia por 15 minutos após 5 tentativas consecutivas
      if (failedAttempts >= 5) {
        lockSql = 'failed_attempts = ?, locked_until = DATE_ADD(NOW(), INTERVAL 15 MINUTE)'
      }

      await db.query(`UPDATE candidate_auth SET ${lockSql} WHERE candidate_id = ?`, [...lockParams, c.candidate_id])

      return sendError(res, 'E-mail ou senha inválidos.', 401)
    }

    // Sucesso: reseta tentativas falhas e registra last_login
    await db.query(
      `UPDATE candidate_auth SET
        failed_attempts = 0,
        locked_until = NULL,
        last_login = NOW()
       WHERE candidate_id = ?`,
      [c.candidate_id]
    )

    const token = signCandidateToken({
      candidate_id: c.candidate_id,
      email: c.email1,
      name: `${c.first_name} ${c.last_name}`.trim(),
    })

    const candidate = await getFormattedCandidate(db, c.candidate_id)

    return sendSuccess(
      res,
      {
        token,
        candidate,
      },
      `Bem-vindo(a), ${c.first_name}!`
    )
  } catch (err) {
    console.error('Erro no login do candidato:', err)
    return sendError(res, 'Erro ao autenticar.', 500)
  }
})

// ============================================================================
// 3. DEFINIR / ALTERAR SENHA DO CANDIDATO
// ============================================================================
router.post('/set-password', authLimiter, textFields('email', 'password', 'current_password'), async (req, res) => {
  try {
    const { email, password, current_password } = req.body
    if (!email?.trim() || !password?.trim()) {
      return sendError(res, 'Informe seu e-mail e nova senha.', 400)
    }

    const policy = validatePasswordPolicy(password.trim())
    if (!policy.valid) {
      return sendError(res, policy.error, 400)
    }

    const db = await getDb()
    const cleanEmail = email.trim().toLowerCase()

    const [candRows] = await db.query(
      'SELECT candidate_id, first_name, last_name, email1 FROM candidate WHERE (email1 = ? OR email2 = ?) AND is_active = 1 LIMIT 1',
      [cleanEmail, cleanEmail]
    )

    if (!candRows.length) {
      return sendError(res, 'Candidato não encontrado.', 404)
    }

    const c = candRows[0]
    const [authRows] = await db.query('SELECT id, password_hash FROM candidate_auth WHERE candidate_id = ? LIMIT 1', [
      c.candidate_id,
    ])

    const authHeader = req.headers.authorization
    let isAuthorized = false

    // 1. Se possui Bearer Token válido do próprio candidato
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1]
      const payload = verifyCandidateToken(token)
      // Token de sessão encerrada (senha trocada, cadastro inativo) não autoriza a troca
      if (payload?.candidate_id === c.candidate_id && !(await getCandidateSessionError(db, payload))) {
        isAuthorized = true
      }
    }

    // 2. Se não está autenticado por token mas possui senha configurada, exige senha atual
    if (!isAuthorized && authRows.length > 0 && authRows[0].password_hash) {
      if (
        current_password?.trim() &&
        (verifyPassword(current_password, authRows[0].password_hash) ||
          verifyPassword(current_password.trim(), authRows[0].password_hash))
      ) {
        isAuthorized = true
      }
    }

    // Se não está autorizado, bloqueia com 401
    if (!isAuthorized) {
      return sendError(res, 'Para alterar a senha, informe sua senha atual ou acesse autenticado.', 401)
    }

    const newHash = hashPassword(password.trim())

    if (authRows.length > 0) {
      await db.query(
        `UPDATE candidate_auth SET
          password_hash = ?,
          password_changed_at = NOW(),
          failed_attempts = 0,
          locked_until = NULL,
          reset_token_hash = NULL,
          reset_token_expires_at = NULL
         WHERE candidate_id = ?`,
        [newHash, c.candidate_id]
      )
    } else {
      await db.query(
        `INSERT INTO candidate_auth (candidate_id, password_hash, failed_attempts, created_at, updated_at)
         VALUES (?, ?, 0, NOW(), NOW())`,
        [c.candidate_id, newHash]
      )
    }

    const token = signCandidateToken({
      candidate_id: c.candidate_id,
      email: c.email1,
      name: `${c.first_name} ${c.last_name}`.trim(),
    })

    const candidate = await getFormattedCandidate(db, c.candidate_id)

    return sendSuccess(
      res,
      {
        token,
        candidate,
      },
      'Senha cadastrada com sucesso!'
    )
  } catch (err) {
    console.error('Erro ao definir senha:', err)
    return sendError(res, 'Erro ao salvar senha.', 500)
  }
})

// ============================================================================
// 4. SOLICITAÇÃO DE RECUPERAÇÃO DE SENHA (Forgot Password — Brevo E-mail)
// ============================================================================
router.post('/forgot-password', textFields('email'), passwordResetLimiter, emailCooldownLimiter, async (req, res) => {
  try {
    const { email } = req.body
    if (!email?.trim()) {
      return sendError(res, 'Informe seu e-mail cadastrado.', 400)
    }

    const db = await getDb()
    const cleanEmail = email.trim().toLowerCase()

    const [candRows] = await db.query(
      'SELECT candidate_id, first_name, last_name, email1 FROM candidate WHERE (email1 = ? OR email2 = ?) AND is_active = 1 LIMIT 1',
      [cleanEmail, cleanEmail]
    )

    let candidateName = ''

    if (candRows.length > 0) {
      const c = candRows[0]
      candidateName = `${c.first_name || ''} ${c.last_name || ''}`.trim()
      const { code, tokenHash } = generateResetToken()

      const [authRows] = await db.query('SELECT id FROM candidate_auth WHERE candidate_id = ? LIMIT 1', [
        c.candidate_id,
      ])

      if (authRows.length > 0) {
        await db.query(
          `UPDATE candidate_auth SET
            reset_token_hash = ?,
            reset_token_expires_at = DATE_ADD(NOW(), INTERVAL ${RESET_CODE_TTL_MINUTES} MINUTE)
           WHERE candidate_id = ?`,
          [tokenHash, c.candidate_id]
        )
      } else {
        await db.query(
          `INSERT INTO candidate_auth (candidate_id, password_hash, reset_token_hash, reset_token_expires_at, created_at, updated_at)
           VALUES (?, '', ?, DATE_ADD(NOW(), INTERVAL ${RESET_CODE_TTL_MINUTES} MINUTE), NOW(), NOW())`,
          [c.candidate_id, tokenHash]
        )
      }

      // Envia o e-mail via Brevo / Transporter centralizado
      await sendPasswordResetEmail({
        toEmail: c.email1,
        candidateName,
        token: code,
        code,
        requestId: req.id || 'forgot-pwd',
      })

      if (
        process.env.NODE_ENV !== 'production' &&
        (!process.env.SMTP_HOST || req.headers['x-test-bypass'] === 'ael-test-suite')
      ) {
        res.locals.devResetToken = code
      }
    } else {
      dummyPasswordVerify()
    }

    const responsePayload = {
      message: 'Se o e-mail informado estiver cadastrado em nossa base, as instruções para redefinição foram enviadas.',
      smtp_configured: Boolean(process.env.SMTP_USER && process.env.SMTP_PASS),
    }

    // Em produção, NUNCA expor token na resposta HTTP
    if (process.env.NODE_ENV !== 'production' && res.locals?.devResetToken) {
      responsePayload.dev_reset_token = res.locals.devResetToken
    }

    return sendSuccess(res, responsePayload)
  } catch (err) {
    console.error('Erro na solicitação de recuperação de senha:', err)
    return sendError(res, 'Erro ao processar solicitação.', 500)
  }
})

// ============================================================================
// 4.1. SOLICITAÇÃO DE PRIMEIRO ACESSO (First Access — Brevo E-mail)
// ============================================================================
router.post('/first-access', textFields('email'), passwordResetLimiter, emailCooldownLimiter, async (req, res) => {
  try {
    const { email } = req.body
    if (!email?.trim()) {
      return sendError(res, 'Informe seu e-mail cadastrado.', 400)
    }

    const db = await getDb()
    const cleanEmail = email.trim().toLowerCase()

    const [candRows] = await db.query(
      'SELECT candidate_id, first_name, last_name, email1 FROM candidate WHERE (email1 = ? OR email2 = ?) AND is_active = 1 LIMIT 1',
      [cleanEmail, cleanEmail]
    )

    let candidateName = ''

    if (candRows.length > 0) {
      const c = candRows[0]
      candidateName = `${c.first_name || ''} ${c.last_name || ''}`.trim()
      const { code, tokenHash } = generateResetToken()

      const [authRows] = await db.query('SELECT id FROM candidate_auth WHERE candidate_id = ? LIMIT 1', [
        c.candidate_id,
      ])

      if (authRows.length > 0) {
        await db.query(
          `UPDATE candidate_auth SET
            reset_token_hash = ?,
            reset_token_expires_at = DATE_ADD(NOW(), INTERVAL ${RESET_CODE_TTL_MINUTES} MINUTE)
           WHERE candidate_id = ?`,
          [tokenHash, c.candidate_id]
        )
      } else {
        await db.query(
          `INSERT INTO candidate_auth (candidate_id, password_hash, reset_token_hash, reset_token_expires_at, created_at, updated_at)
           VALUES (?, '', ?, DATE_ADD(NOW(), INTERVAL ${RESET_CODE_TTL_MINUTES} MINUTE), NOW(), NOW())`,
          [c.candidate_id, tokenHash]
        )
      }

      // Envia o e-mail de primeiro acesso via Brevo
      await sendFirstAccessEmail({
        toEmail: c.email1,
        candidateName,
        token: code,
        code,
        requestId: req.id || 'first-access',
      })

      if (
        process.env.NODE_ENV !== 'production' &&
        (!process.env.SMTP_HOST || req.headers['x-test-bypass'] === 'ael-test-suite')
      ) {
        res.locals.devResetToken = code
      }
    } else {
      dummyPasswordVerify()
    }

    const responsePayload = {
      message:
        'Se o e-mail informado estiver cadastrado em nossa base, as instruções de primeiro acesso foram enviadas.',
      smtp_configured: Boolean(process.env.SMTP_USER && process.env.SMTP_PASS),
    }

    // Em produção, NUNCA expor token na resposta HTTP
    if (process.env.NODE_ENV !== 'production' && res.locals?.devResetToken) {
      responsePayload.dev_reset_token = res.locals.devResetToken
    }

    return sendSuccess(res, responsePayload)
  } catch (err) {
    console.error('Erro na solicitação de primeiro acesso:', err)
    return sendError(res, 'Erro ao processar solicitação.', 500)
  }
})

// ============================================================================
// 5. REDEFINIÇÃO DE SENHA COM CÓDIGO DE 6 DÍGITOS (Reset Password)
// ============================================================================
router.post('/reset-password', resetCodeLimiter, textFields('code', 'token', 'password'), async (req, res) => {
  try {
    const rawCode = (req.body.code || req.body.token || '').toString().trim()
    const { password } = req.body

    if (!rawCode || !password?.trim()) {
      return sendError(res, 'Código de verificação e nova senha são obrigatórios.', 400)
    }

    const policy = validatePasswordPolicy(password.trim())
    if (!policy.valid) {
      return sendError(res, policy.error, 400)
    }

    const db = await getDb()
    const tokenHash = hashResetToken(rawCode)

    const [authRows] = await db.query(
      `SELECT ca.id, ca.candidate_id, c.first_name, c.last_name, c.email1
       FROM candidate_auth ca
       JOIN candidate c ON ca.candidate_id = c.candidate_id
       WHERE ca.reset_token_hash = ? AND ca.reset_token_expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    )

    if (!authRows.length) {
      return sendError(
        res,
        'Código de verificação incorreto ou expirado. Verifique o código recebido por e-mail ou solicite um novo.',
        400
      )
    }

    const user = authRows[0]
    const newHash = hashPassword(password.trim())

    await db.query(
      `UPDATE candidate_auth SET
        password_hash = ?,
        password_changed_at = NOW(),
        failed_attempts = 0,
        locked_until = NULL,
        reset_token_hash = NULL,
        reset_token_expires_at = NULL
       WHERE id = ?`,
      [newHash, user.id]
    )

    console.log(`[AUTH] Senha redefinida com sucesso para o candidato ID ${user.candidate_id}`)

    const sessionToken = signCandidateToken({
      candidate_id: user.candidate_id,
      email: user.email1,
      name: `${user.first_name} ${user.last_name}`.trim(),
    })

    const candidate = await getFormattedCandidate(db, user.candidate_id)

    return sendSuccess(
      res,
      {
        token: sessionToken,
        candidate,
      },
      'Senha redefinida com sucesso! Você já está conectado ao seu painel.'
    )
  } catch (err) {
    console.error('Erro ao redefinir senha:', err)
    return sendError(res, 'Erro ao redefinir senha.', 500)
  }
})

// ============================================================================

// 6. MEU PERFIL (AUTENTICADO VIA TOKEN)
// ============================================================================
router.get('/me', candidateAuth, async (req, res) => {
  try {
    const db = await getDb()
    const candidate = await getFormattedCandidate(db, req.candidate.candidate_id)
    if (!candidate) {
      return sendError(res, 'Perfil não encontrado.', 404)
    }
    return sendSuccess(res, { candidate })
  } catch (err) {
    return sendError(res, 'Erro ao carregar perfil.', 500)
  }
})

// ============================================================================
// 7. CADASTRO / ATUALIZAÇÃO NO BANCO DE TALENTOS & CANDIDATURA DIRETA
// ============================================================================
router.post(
  '/register',
  registrationLimiter,
  talentPoolRegistrationUpload,
  textFields(
    'email',
    'password',
    'current_password',
    'code',
    'token',
    'first_name',
    'last_name',
    'phone',
    'city',
    'state',
    'linkedin',
    'desired_role',
    'travel_availability',
    'can_relocate',
    'desired_pay',
    'experience_years',
    'notes',
    'no_experience',
    'consent_lgpd',
    'job_id',
    'current_employer',
    'last_role',
    'education_level',
    'course',
    'institution',
    'graduation_year',
    'address'
  ),
  async (req, res) => {
    const db = await getDb()
    const conn = await db.getConnection()

    try {
      // READ COMMITTED só nesta transação: em REPEATABLE READ, as buscas/remoções sem resultado
      // nos registros de um candidato novo (extra_field, attachment) travam o fim do índice
      // (gap lock), e cadastros simultâneos entravam em deadlock (500). A unicidade do e-mail
      // continua garantida pelo índice único idx_candidate_email1_unique.
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
      await conn.beginTransaction()

      const {
        first_name,
        last_name,
        email,
        phone,
        password,
        city,
        state,
        linkedin,
        desired_role,
        travel_availability,
        can_relocate,
        desired_pay,
        experience_years,
        notes,
        key_skills,
        consent_lgpd,
        job_id,
      } = req.body

      const resumeFile = req.files?.resume?.[0] || req.file || null
      const photoFile = req.files?.photo?.[0] || null

      if (resumeFile) {
        const v = await validateUploadedFile(resumeFile.path, resumeFile.originalname)
        if (!v.valid) {
          await conn.rollback()
          return sendError(res, v.error || 'Arquivo de currículo inválido.', 400)
        }
      }

      if (photoFile) {
        const v = await validateUploadedFile(photoFile.path, photoFile.originalname)
        if (!v.valid) {
          await conn.rollback()
          return sendError(res, v.error || 'Arquivo de foto inválido.', 400)
        }
      }

      // Parse e Sanitização de Formações e Experiências
      let educationsList = []
      if (req.body.educations) {
        try {
          const raw = typeof req.body.educations === 'string' ? JSON.parse(req.body.educations) : req.body.educations
          educationsList = sanitizeEducations(raw)
        } catch (e) {
          console.warn('Erro ao parsear educations:', e.message)
        }
      }

      // Experiência profissional é opcional. Campo ausente preserva o histórico salvo;
      // lista enviada (mesmo vazia) é a versão do candidato; estrutura inválida é recusada
      // antes de gravar qualquer coisa. Cartões vazios são descartados.
      const experiencesInput = parseExperiencesInput(req.body.experiences)
      if (experiencesInput.error) {
        await conn.rollback()
        return sendError(res, experiencesInput.error, 400)
      }
      const experiencesProvided = experiencesInput.provided
      const experiencesList = experiencesInput.list
      if (!fitsExtraFieldValue(JSON.stringify(experiencesList))) {
        await conn.rollback()
        return sendError(res, 'As experiências informadas excedem o tamanho máximo permitido.', 400)
      }
      // "Não possuo experiência / primeiro emprego": vale só junto de uma lista vazia
      const noExperienceFlag = parseNoExperienceFlag(req.body.no_experience)
      const declaresNoExperience = noExperienceFlag === true && experiencesProvided && experiencesList.length === 0

      // Validações obrigatórias
      if (!first_name?.trim() || !last_name?.trim() || !email?.trim() || !phone?.trim()) {
        await conn.rollback()
        return sendError(res, 'Preencha os campos obrigatórios: Nome, Sobrenome, E-mail e WhatsApp/Telefone.', 400)
      }

      // Consentimento LGPD é obrigatório — validado também no servidor, não apenas no formulário
      if (!['true', '1', true, 1].includes(consent_lgpd)) {
        await conn.rollback()
        return sendError(
          res,
          'É necessário concordar com o Termo de Consentimento (LGPD) para concluir o cadastro.',
          400
        )
      }

      const cleanEmail = email.trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        await conn.rollback()
        return sendError(res, 'E-mail inválido.', 400)
      }

      // Categorias de múltipla escolha (áreas de interesse e CNH)
      const areasField = readMultiValueField(req.body.interest_area, 'Áreas de Interesse')
      const cnhField = readMultiValueField(req.body.driver_license, 'CNH')
      if (areasField.error || cnhField.error) {
        await conn.rollback()
        return sendError(res, areasField.error || cnhField.error, 400)
      }
      if (req.body.interest_area !== undefined && !areasField.items.length) {
        await conn.rollback()
        return sendError(res, 'Selecione pelo menos uma área de interesse.', 400)
      }
      const interestArea = serializeList(areasField.items)
      const driverLicense = serializeList(parseCnh(cnhField.items))
      // Nunca deixa o banco truncar a lista: o valor tem de caber inteiro em extra_field.value
      if (!fitsExtraFieldValue(interestArea) || !fitsExtraFieldValue(driverLicense)) {
        await conn.rollback()
        return sendError(res, 'As opções selecionadas excedem o tamanho máximo permitido.', 400)
      }

      const cleanPhone = phone.trim()
      const cleanFirst = first_name.trim()
      const cleanLast = last_name.trim()

      // 1. DEDUPLICAÇÃO & BLOQUEIO DE CADASTRO DUPLICADO
      const [existing] = await conn.query(
        'SELECT candidate_id, source, current_employer FROM candidate WHERE email1 = ? OR email2 = ? LIMIT 1',
        [cleanEmail, cleanEmail]
      )

      let candidateId
      let isNew = false
      const fieldsToDelete = []
      let clearEmployer = false

      // Verifica se o usuário enviou um token válido de autenticação
      const authHeader = req.headers.authorization
      let authenticatedCandidateId = null
      // Sessão com assinatura válida mas encerrada (senha trocada em outro aparelho / inativo)
      let revokedSession = null
      if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1]
        const payload = verifyCandidateToken(token)
        if (payload?.candidate_id) {
          const sessionError = await getCandidateSessionError(conn, payload)
          if (sessionError) revokedSession = { candidateId: payload.candidate_id, message: sessionError }
          else authenticatedCandidateId = payload.candidate_id
        }
      }

      // Empresa e último cargo vêm só da experiência informada (o cargo desejado não é um cargo ocupado)
      const mainEmployer = String(experiencesList[0]?.company || req.body.current_employer || '').slice(0, 128)
      const mainRole = experiencesList[0]?.role || req.body.last_role || ''

      if (existing.length > 0) {
        // Se o e-mail já existe e quem está enviando NÃO é o candidato autenticado:
        if (!authenticatedCandidateId || Number(authenticatedCandidateId) !== Number(existing[0].candidate_id)) {
          await conn.rollback()
          // O próprio candidato com a sessão encerrada: pede novo login em vez do aviso de e-mail duplicado
          if (revokedSession && Number(revokedSession.candidateId) === Number(existing[0].candidate_id)) {
            return sendError(res, revokedSession.message, 401)
          }
          return sendError(
            res,
            'Este e-mail já possui cadastro em nosso sistema. Por favor, acesse a Área do Candidato para entrar com sua senha ou recuperar seu acesso.',
            409
          )
        }

        candidateId = existing[0].candidate_id

        // Situação de experiência já gravada, para preservar o que não foi enviado e remover
        // só o que o próprio candidato apagou
        const [savedRows] = await conn.query(
          `SELECT field_name, value FROM extra_field
           WHERE data_item_id = ? AND data_item_type = 100
             AND field_name IN ('Historico Profissional', 'Ultimo Cargo', 'Tempo de Experiencia')`,
          [candidateId]
        )
        const saved = Object.fromEntries(savedRows.map((r) => [r.field_name, r.value]))
        let savedFirst = null
        try {
          savedFirst = sanitizeExperiences(JSON.parse(saved['Historico Profissional'] || '[]'))[0] || null
        } catch {}

        // Experiência informada é validada também aqui (as já gravadas e não alteradas continuam aceitas)
        let savedHistory = []
        try {
          savedHistory = sanitizeExperiences(JSON.parse(saved['Historico Profissional'] || '[]'))
        } catch {}
        const experienceError = experiencesProvided
          ? experienceValidationError(experiencesList, { saved: savedHistory })
          : ''
        if (experienceError) {
          await conn.rollback()
          return sendError(res, experienceError, 400)
        }

        if (experiencesProvided && experiencesList.length === 0) fieldsToDelete.push('Historico Profissional')
        // Empresa e último cargo que vinham da 1ª experiência salva saem quando ela é removida e a
        // nova 1ª não os informa; os cadastrados por outro meio (RH no OpenCATS) são preservados
        if (
          experiencesProvided &&
          !experiencesList[0]?.role &&
          savedFirst?.role &&
          saved['Ultimo Cargo'] === savedFirst.role
        ) {
          fieldsToDelete.push('Ultimo Cargo')
        }
        if (
          experiencesProvided &&
          !experiencesList[0]?.company &&
          savedFirst?.company &&
          existing[0].current_employer === savedFirst.company
        ) {
          clearEmployer = true
        }
        // A declaração de primeiro emprego deixa de valer quando o candidato a desmarca ou informa experiência
        if (
          isNoExperienceDeclared(saved['Tempo de Experiencia']) &&
          !declaresNoExperience &&
          (noExperienceFlag === false || experiencesList.length > 0)
        ) {
          fieldsToDelete.push('Tempo de Experiencia')
        }

        await conn.query(
          `UPDATE candidate SET
          first_name = ?,
          last_name = ?,
          phone_cell = ?,
          city = ?,
          state = ?,
          web_site = IF(?, ?, web_site),
          current_employer = IF(?, NULL, COALESCE(NULLIF(?, ''), current_employer)),
          desired_pay = COALESCE(NULLIF(?, ''), desired_pay),
          can_relocate = IF(?, ?, can_relocate),
          notes = IF(?, NULLIF(?, ''), notes),
          key_skills = COALESCE(NULLIF(?, ''), key_skills),
          date_modified = NOW()
        WHERE candidate_id = ?`,
          [
            cleanFirst,
            cleanLast,
            cleanPhone,
            city?.trim() || null,
            state?.trim()?.toUpperCase() || null,
            // Campos ausentes na requisição (ex.: candidatura em 1 clique) preservam o valor salvo
            linkedin !== undefined ? 1 : 0,
            linkedin?.trim() || null,
            clearEmployer ? 1 : 0,
            mainEmployer.trim(),
            desired_pay?.trim() || '',
            can_relocate !== undefined ? 1 : 0,
            can_relocate === '1' || can_relocate === true || can_relocate === 'true' ? 1 : 0,
            // Resumo enviado (mesmo vazio) é o texto do candidato; ausente, o salvo é preservado
            notes !== undefined ? 1 : 0,
            notes?.trim() || '',
            Array.isArray(key_skills) ? key_skills.join(', ') : key_skills?.trim() || '',
            candidateId,
          ]
        )
      } else {
        isNew = true
        const experienceError = experienceValidationError(experiencesList)
        if (experienceError) {
          await conn.rollback()
          return sendError(res, experienceError, 400)
        }
        const [insertRes] = await conn.query(
          `INSERT INTO candidate (
          first_name, last_name, email1, phone_cell,
          city, state, web_site, current_employer,
          desired_pay, can_relocate, notes, key_skills,
          source, is_active, date_created, date_modified, entered_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Banco de Talentos A&L', 1, NOW(), NOW(), 0)`,
          [
            cleanFirst,
            cleanLast,
            cleanEmail,
            cleanPhone,
            city?.trim() || 'Parauapebas',
            state?.trim()?.toUpperCase() || 'PA',
            linkedin?.trim() || null,
            mainEmployer.trim() || null,
            desired_pay?.trim() || null,
            can_relocate === '1' || can_relocate === true || can_relocate === 'true' ? 1 : 0,
            notes?.trim() || null,
            Array.isArray(key_skills) ? key_skills.join(', ') : key_skills?.trim() || null,
          ]
        )
        candidateId = insertRes.insertId
      }

      // 2. EXTRA FIELDS
      const primaryEducation = educationsList[0] || {}
      const extraFieldsMap = {
        'Area de Interesse': interestArea || null,
        'Cargo Desejado': desired_role?.trim() || null,
        'Disponibilidade para Viagens': travel_availability?.trim() || null,
        CNH: driverLicense || null,
        Escolaridade: primaryEducation.level || req.body.education_level || null,
        Curso: primaryEducation.course || req.body.course || null,
        'Instituicao de Ensino': primaryEducation.institution || req.body.institution || null,
        'Ano de Conclusao': primaryEducation.year || req.body.graduation_year || null,
        'Tempo de Experiencia': declaresNoExperience ? NO_EXPERIENCE_VALUE : experience_years?.trim() || null,
        'Ultimo Cargo': mainRole.trim() || null,
        'Formacao Academica': educationsList.length ? JSON.stringify(educationsList) : null,
        'Historico Profissional': experiencesList.length ? JSON.stringify(experiencesList) : null,
        'Consentimento LGPD': consent_lgpd
          ? `Autorizado em ${new Date().toLocaleString('pt-BR')} (IP: ${req.ip || '127.0.0.1'})`
          : null,
      }

      // Campos que o próprio candidato esvaziou (só em cadastros existentes)
      for (const fieldName of fieldsToDelete) {
        if (extraFieldsMap[fieldName]) continue
        await conn.query('DELETE FROM extra_field WHERE data_item_id = ? AND data_item_type = 100 AND field_name = ?', [
          candidateId,
          fieldName,
        ])
      }

      for (const [fieldName, val] of Object.entries(extraFieldsMap)) {
        if (val !== null && val !== undefined && val !== '') {
          await conn.query(
            'DELETE FROM extra_field WHERE data_item_id = ? AND data_item_type = 100 AND field_name = ?',
            [candidateId, fieldName]
          )
          await conn.query(
            'INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, ?, ?, 0, 100)',
            [candidateId, fieldName, String(val)]
          )
        }
      }

      // Validação de arquivo de upload enviado
      if (req.file) {
        const validation = await validateUploadedFile(req.file.path, req.file.originalname)
        if (!validation.valid) {
          await conn.rollback()
          return sendError(res, validation.error || 'Arquivo de currículo inválido.', 400)
        }
      }

      // 3. CANDIDATE_AUTH (Grava senha exclusivamente no cadastro de NOVO candidato)
      // Bloqueia qualquer alteração de senha de candidatos pré-existentes via /register
      if (isNew && password && password.trim().length >= 8) {
        const pwdPolicy = validatePasswordPolicy(password.trim())
        if (pwdPolicy.valid) {
          const newHash = hashPassword(password.trim())
          await conn.query(
            `INSERT INTO candidate_auth (candidate_id, password_hash, failed_attempts, created_at, updated_at)
           VALUES (?, ?, 0, NOW(), NOW())`,
            [candidateId, newHash]
          )
        }
      }

      // 4. ANEXO DE CURRÍCULO E FOTO DE PERFIL
      let attachmentId = null
      if (resumeFile) {
        attachmentId = await saveCandidateAttachment(conn, candidateId, resumeFile, { isNewCandidate: isNew })
      }
      let photoAttachmentId = null
      if (photoFile) {
        photoAttachmentId = await saveCandidatePhoto(conn, candidateId, photoFile, { isNewCandidate: isNew })
      }

      // 5. SE `job_id` INFORMADO, VINCULA AO PIPELINE DA VAGA
      let appliedJobTitle = null
      // Vaga informada que não aceita mais candidaturas: o perfil é salvo, e a resposta avisa
      let jobUnavailable = false
      if (job_id) {
        const jobId = parseInt(job_id)
        if (jobId) {
          const [jobCheck] = await conn.query(
            'SELECT title, status, public, is_admin_hidden FROM joborder WHERE joborder_id = ?',
            [jobId]
          )
          const jobIsOpen = jobCheck.length > 0 && isJobPublished(jobCheck[0])
          jobUnavailable = !jobIsOpen
          if (jobIsOpen) {
            appliedJobTitle = jobCheck[0].title

            const [existsInJob] = await conn.query(
              'SELECT candidate_joborder_id FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?',
              [candidateId, jobId]
            )

            if (existsInJob.length > 0) {
              await conn.rollback()
              return sendError(
                res,
                `Este e-mail já possui uma candidatura registrada para a vaga "${appliedJobTitle}". Acesse a Área do Candidato para acompanhar o processo seletivo.`,
                409
              )
            }

            await conn.query(
              `INSERT INTO candidate_joborder (
              candidate_id, joborder_id, status, added_by, date_created, date_modified
            ) VALUES (?, ?, 100, 0, NOW(), NOW())`,
              [candidateId, jobId]
            )

            await conn.query(
              `INSERT INTO candidate_joborder_status_history (
              candidate_id, joborder_id, date, status_from, status_to
            ) VALUES (?, ?, NOW(), 0, 100)`,
              [candidateId, jobId]
            )
          }
        }
      }

      // 6. REGISTRO DE ATIVIDADE
      const activityNote = appliedJobTitle
        ? `Candidatura enviada para a vaga "${appliedJobTitle}" e perfil registrado no Banco de Talentos.`
        : isNew
          ? `Cadastro realizado no Banco de Talentos A&L (Área: ${interestArea || 'Geral'})`
          : `Perfil atualizado no Banco de Talentos A&L (Área: ${interestArea || 'Geral'})`

      await conn.query(
        `INSERT INTO activity (
        data_item_id, data_item_type, type, notes, date_created, entered_by
      ) VALUES (?, 100, 400, ?, NOW(), 0)`,
        [candidateId, activityNote]
      )

      await conn.commit()

      const token = signCandidateToken({
        candidate_id: candidateId,
        email: cleanEmail,
        name: `${cleanFirst} ${cleanLast}`,
      })

      return sendSuccess(
        res,
        {
          isNew,
          token,
          candidate_id: candidateId,
          attachment_id: attachmentId,
          photo_attachment_id: photoAttachmentId,
          job_title: appliedJobTitle,
          job_unavailable: jobUnavailable,
        },
        appliedJobTitle
          ? `Candidatura para a vaga "${appliedJobTitle}" realizada com sucesso!`
          : jobUnavailable
            ? 'Seu perfil foi salvo no Banco de Talentos, mas esta vaga não está mais aceitando candidaturas.'
            : isNew
              ? 'Cadastro realizado com sucesso no Banco de Talentos da A&L Engenharia!'
              : 'Perfil atualizado com sucesso no Banco de Talentos!',
        200
      )
    } catch (err) {
      await conn.rollback()
      console.error('Erro no cadastro do Banco de Talentos:', err)

      // Corrida entre dois cadastros simultâneos com o mesmo e-mail (ex.: duplo
      // clique) — o índice único de candidate.email1 é quem decide por último.
      if (err.code === 'ER_DUP_ENTRY') {
        return sendError(
          res,
          'Este e-mail já possui cadastro em nosso sistema. Por favor, acesse a Área do Candidato para entrar com sua senha ou recuperar seu acesso.',
          409
        )
      }

      return sendError(res, 'Erro interno ao processar cadastro.', 500)
    } finally {
      conn.release()
    }
  }
)

// ============================================================================
// UPLOAD EXCLUSIVO DE FOTO DE PERFIL (PORTAL DO CANDIDATO)
// ============================================================================
router.post('/photo', candidateAuth, upload.single('photo'), async (req, res) => {
  if (!req.file) {
    return sendError(res, 'Nenhuma imagem foi enviada.', 400)
  }

  const v = await validateUploadedFile(req.file.path, req.file.originalname)
  if (!v.valid) {
    return sendError(res, v.error || 'Arquivo de foto inválido.', 400)
  }

  // Transação: a troca (DELETE antigo + INSERT novo + extra_field) é atômica, então
  // uma falha no meio não deixa o banco apontando para um arquivo que a limpeza
  // de uploads (cleanupUploadsOnFinish) vai apagar.
  const db = await getDb()
  const conn = await db.getConnection()
  try {
    await conn.beginTransaction()
    const photoId = await saveCandidatePhoto(conn, req.candidate.candidate_id, req.file)
    await conn.commit()
    const photo_url = photoUrl(photoId)
    return sendSuccess(res, { photo_id: photoId, photo_url }, 'Foto de perfil atualizada com sucesso!')
  } catch (err) {
    await conn.rollback().catch(() => {})
    console.error('Erro ao salvar foto de perfil:', err)
    return sendError(res, 'Erro ao salvar foto de perfil.', 500)
  } finally {
    conn.release()
  }
})

// ============================================================================
// SOLICITAÇÃO DE EXCLUSÃO DE CONTA (LGPD)
// ============================================================================
// A exclusão não é automática: os dados do candidato podem estar vinculados a
// processos seletivos em andamento ou concluídos que a A&L Engenharia precisa
// reter por obrigação legal/auditoria (integridade relacional do OpenCATS).
// Em vez disso, registramos a solicitação como atividade no perfil do
// candidato, visível ao RH no painel administrativo, para análise manual.
router.post('/request-deletion', candidateAuth, async (req, res) => {
  try {
    const db = await getDb()
    await db.execute(
      `
      INSERT INTO activity (data_item_type, data_item_id, entered_by, date_occurred, date_created, date_modified, type, notes)
      VALUES (100, ?, ?, NOW(), NOW(), NOW(), 100, ?)
    `,
      [
        req.candidate.candidate_id,
        req.candidate.candidate_id,
        `[LGPD] Candidato solicitou exclusão da conta e dos dados pessoais em ${new Date().toLocaleString('pt-BR')}. Requer análise e ação manual do RH.`,
      ]
    )

    return sendSuccess(
      res,
      {},
      'Sua solicitação de exclusão foi registrada. Nossa equipe de RH entrará em contato para confirmar o andamento.'
    )
  } catch (err) {
    console.error('Erro ao registrar solicitação de exclusão:', err)
    return sendError(res, 'Erro ao registrar solicitação de exclusão.', 500)
  }
})

// ============================================================================
// UPLOAD EXCLUSIVO DE CURRÍCULO (PORTAL DO CANDIDATO)
// ============================================================================
router.post('/resume', candidateAuth, upload.single('resume'), async (req, res) => {
  if (!req.file) {
    return sendError(res, 'Nenhum arquivo de currículo foi enviado.', 400)
  }

  const v = await validateUploadedFile(req.file.path, req.file.originalname)
  if (!v.valid) {
    return sendError(res, v.error || 'Arquivo de currículo inválido.', 400)
  }

  const db = await getDb()
  const conn = await db.getConnection()
  try {
    await conn.beginTransaction()
    const resumeId = await saveCandidateAttachment(conn, req.candidate.candidate_id, req.file)
    await conn.commit()
    return sendSuccess(
      res,
      { resume_attachment_id: resumeId, resume_filename: req.file.originalname },
      'Currículo atualizado com sucesso!'
    )
  } catch (err) {
    await conn.rollback().catch(() => {})
    console.error('Erro ao salvar currículo:', err)
    return sendError(res, 'Erro ao salvar currículo.', 500)
  } finally {
    conn.release()
  }
})

// ============================================================================
// 8. LISTAGEM DO BANCO DE TALENTOS PARA O RH (Protegido com adminAuth & Filtros SQL)
// ============================================================================
router.get('/candidates', adminAuth, async (req, res) => {
  try {
    const db = await getDb()
    const { search, area, experience, education, state, city } = req.query

    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50))
    const offset = (page - 1) * limit

    const whereClauses = ['c.is_active = 1']
    const params = []

    if (search?.trim()) {
      const term = `%${search.trim()}%`
      whereClauses.push(`(
        CONCAT(c.first_name, ' ', c.last_name) LIKE ?
        OR c.email1 LIKE ?
        OR c.phone_cell LIKE ?
        OR c.city LIKE ?
        OR c.key_skills LIKE ?
        OR c.notes LIKE ?
        OR c.current_employer LIKE ?
        OR EXISTS (
          SELECT 1 FROM extra_field ef_search
          WHERE ef_search.data_item_id = c.candidate_id
            AND ef_search.data_item_type = 100
            AND ef_search.value LIKE ?
        )
      )`)
      params.push(term, term, term, term, term, term, term, term)
    }

    if (city?.trim()) {
      whereClauses.push(`c.city LIKE ?`)
      params.push(`%${city.trim()}%`)
    }

    if (state?.trim()) {
      whereClauses.push(`c.state = ?`)
      params.push(state.trim().toUpperCase())
    }

    if (area?.trim()) {
      // Área da lista oficial: compara com cada item do valor salvo ("A; B"), aceitando também
      // o que o RH digita no OpenCATS ("A;B", "A ; B").
      // Texto livre (ex.: "Segurança"): mantém a busca parcial.
      const areaKey = categoryKey(area)
      const isListedArea = (await getInterestAreas(db)).some((item) => categoryKey(item) === areaKey)
      const areaCondition = isListedArea
        ? // Separador do portal é ';'; valores digitados pelo RH no OpenCATS podem usar ','
          `(LOCATE(CONCAT(';', ?, ';'), CONCAT(';', REGEXP_REPLACE(TRIM(ef_area.value), '[[:space:]]*;[[:space:]]*', ';'), ';')) > 0
            OR LOCATE(CONCAT(';', ?, ';'), CONCAT(';', REGEXP_REPLACE(TRIM(ef_area.value), '[[:space:]]*[;,][[:space:]]*', ';'), ';')) > 0)`
        : 'ef_area.value LIKE ?'

      whereClauses.push(`EXISTS (
        SELECT 1 FROM extra_field ef_area
        WHERE ef_area.data_item_id = c.candidate_id
          AND ef_area.data_item_type = 100
          AND ef_area.field_name = 'Area de Interesse'
          AND ${areaCondition}
      )`)
      if (isListedArea) params.push(area.trim(), area.trim())
      else params.push(`%${area.trim()}%`)
    }

    if (typeof experience === 'string' && experience.trim() === EXPERIENCE_FILTER_NOT_INFORMED) {
      // Nada informado: nem tempo de experiência (ou declaração de primeiro emprego) nem histórico
      // com cargo, empresa ou atividades (o cartão vazio gravado por versões antigas não conta)
      whereClauses.push(`NOT EXISTS (
        SELECT 1 FROM extra_field ef_exp
        WHERE ef_exp.data_item_id = c.candidate_id
          AND ef_exp.data_item_type = 100
          AND (
            (ef_exp.field_name = 'Tempo de Experiencia' AND TRIM(ef_exp.value) <> '')
            OR (ef_exp.field_name = 'Historico Profissional'
              AND ef_exp.value REGEXP '"(role|company|activities)"[[:space:]]*:[[:space:]]*"[^"]')
          )
      )`)
    } else if (typeof experience === 'string' && experience.trim()) {
      whereClauses.push(`EXISTS (
        SELECT 1 FROM extra_field ef_exp
        WHERE ef_exp.data_item_id = c.candidate_id
          AND ef_exp.data_item_type = 100
          AND ef_exp.field_name = 'Tempo de Experiencia'
          AND REPLACE(ef_exp.value, '+', ' ') LIKE ?
      )`)
      params.push(
        `%${experience
          .trim()
          .slice(0, 60)
          .replace(/[\\%_]/g, '\\$&')}%`
      )
    }

    if (typeof education === 'string' && education.trim()) {
      // Grupos e níveis da configuração única (inclui os valores antigos equivalentes);
      // texto livre (valores digitados no OpenCATS) segue a busca por trecho.
      const levels = educationFilterValues(education)
      // Filtro por grupo também acha textos livres pelo trecho (ex.: "Ensino Superior Completo")
      const keywords = levels ? educationFilterKeywords(education) : []
      const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`
      const conditions = levels
        ? [`TRIM(ef_edu.value) IN (${levels.map(() => '?').join(', ')})`, ...keywords.map(() => 'ef_edu.value LIKE ?')]
        : ['ef_edu.value LIKE ?']
      const match = `(${conditions.join(' OR ')})`
      whereClauses.push(`EXISTS (
        SELECT 1 FROM extra_field ef_edu
        WHERE ef_edu.data_item_id = c.candidate_id
          AND ef_edu.data_item_type = 100
          AND ef_edu.field_name = 'Escolaridade'
          AND ${match}
      )`)
      if (levels) params.push(...levels, ...keywords.map(like))
      else params.push(like(education.trim()))
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''

    // 1. Contagem total com todos os filtros aplicados
    const countSql = `SELECT COUNT(DISTINCT c.candidate_id) as total FROM candidate c ${whereSql}`
    const [countResult] = await db.query(countSql, params)
    const total = countResult[0]?.total || 0

    // 2. Consulta paginada com ordenação
    const selectSql = `
      SELECT
        c.candidate_id,
        c.first_name,
        c.last_name,
        c.email1,
        c.phone_cell,
        c.city,
        c.state,
        c.web_site,
        c.current_employer,
        c.desired_pay,
        c.can_relocate,
        c.notes,
        c.key_skills,
        c.source,
        c.date_created,
        c.date_modified,
        a.attachment_id,
        a.original_filename,
        photo_att.photo_attachment_id,
        (
          SELECT GROUP_CONCAT(DISTINCT j.title SEPARATOR ', ')
          FROM candidate_joborder cj
          JOIN joborder j ON j.joborder_id = cj.joborder_id
          WHERE cj.candidate_id = c.candidate_id
        ) as applied_jobs_titles,
        (
          SELECT COUNT(cj.candidate_joborder_id)
          FROM candidate_joborder cj
          WHERE cj.candidate_id = c.candidate_id
        ) as total_applications
      FROM candidate c
      LEFT JOIN (
        SELECT data_item_id, MAX(attachment_id) as attachment_id, original_filename
        FROM attachment
        WHERE data_item_type = 100 AND resume = 1
        GROUP BY data_item_id
      ) a ON a.data_item_id = c.candidate_id
      LEFT JOIN (
        SELECT data_item_id, MAX(attachment_id) as photo_attachment_id
        FROM attachment
        WHERE data_item_type = 100 AND resume = 0 AND content_type LIKE 'image/%'
        GROUP BY data_item_id
      ) photo_att ON photo_att.data_item_id = c.candidate_id
      ${whereSql}
      ORDER BY c.date_created DESC
      LIMIT ? OFFSET ?
    `

    const [candidates] = await db.query(selectSql, [...params, limit, offset])

    const candidateIds = candidates.map((c) => c.candidate_id)
    const extraFieldsByCand = {}

    if (candidateIds.length > 0) {
      const [extraRows] = await db.query(
        `SELECT data_item_id, field_name, value
         FROM extra_field
         WHERE data_item_type = 100 AND data_item_id IN (?)`,
        [candidateIds]
      )

      for (const row of extraRows) {
        if (row.field_name === 'Senha Hash') continue

        if (!extraFieldsByCand[row.data_item_id]) {
          extraFieldsByCand[row.data_item_id] = {}
        }
        extraFieldsByCand[row.data_item_id][row.field_name] = row.value
      }
    }

    const formatted = candidates.map((c) => {
      const extras = extraFieldsByCand[c.candidate_id] || {}

      let educations = []
      try {
        if (extras['Formacao Academica']) educations = JSON.parse(extras['Formacao Academica'])
      } catch {}

      let experiences = []
      try {
        if (extras['Historico Profissional'])
          experiences = sanitizeExperiences(JSON.parse(extras['Historico Profissional']))
      } catch {}

      return {
        candidate_id: c.candidate_id,
        full_name: `${c.first_name || ''} ${c.last_name || ''}`.trim(),
        first_name: c.first_name,
        last_name: c.last_name,
        email: c.email1,
        phone: c.phone_cell,
        whatsapp_link: formatWhatsAppUrl(c.phone_cell, c.first_name),
        city: c.city,
        state: c.state,
        linkedin: c.web_site,
        current_employer: c.current_employer,
        desired_pay: c.desired_pay,
        can_relocate: Boolean(c.can_relocate),
        notes: c.notes,
        key_skills: c.key_skills
          ? c.key_skills
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        source: c.source,
        date_created: c.date_created,
        attachment_id: c.attachment_id,
        photo_attachment_id: c.photo_attachment_id || null,
        photo_url: c.photo_attachment_id ? photoUrl(c.photo_attachment_id) : null,
        applied_jobs_titles: c.applied_jobs_titles,
        total_applications: c.total_applications || 0,

        interest_area: extras['Area de Interesse'] || null,
        desired_role: extras['Cargo Desejado'] || null,
        travel_availability: extras['Disponibilidade para Viagens'] || null,
        driver_license: extras['CNH'] || null,
        education_level: extras['Escolaridade'] || null,
        course: extras['Curso'] || null,
        institution: extras['Instituicao de Ensino'] || null,
        graduation_year: extras['Ano de Conclusao'] || null,
        experience_years: extras['Tempo de Experiencia'] || null,
        last_role: extras['Ultimo Cargo'] || null,
        no_experience: isNoExperienceDeclared(extras['Tempo de Experiencia']) && experiences.length === 0,
        educations,
        experiences,
      }
    })

    return res.json({
      success: true,
      page,
      limit,
      total,
      candidates: formatted,
    })
  } catch (err) {
    console.error('Erro ao consultar Banco de Talentos:', err)
    return sendError(res, 'Erro ao consultar candidatos.', 500)
  }
})

// ============================================================================
// 9. DETALHES COMPLETOS DE UM CANDIDATO NO PAINEL DO RH (Protegido com adminAuth)
// ============================================================================
router.get('/candidates/:id', adminAuth, async (req, res) => {
  try {
    const db = await getDb()
    const candidateId = parseInt(req.params.id)
    if (!candidateId || isNaN(candidateId)) {
      return sendError(res, 'ID inválido.', 400)
    }

    const candidate = await getFormattedCandidate(db, candidateId, { forStaff: true })
    if (!candidate) {
      return sendError(res, 'Candidato não encontrado.', 404)
    }

    return sendSuccess(res, { candidate })
  } catch (err) {
    console.error('Erro ao buscar candidato:', err)
    return sendError(res, 'Erro ao buscar candidato.', 500)
  }
})

// ============================================================================
// 10. VINCULAR CANDIDATO DO BANCO DE TALENTOS A UMA VAGA (Protegido com adminAuth)
// ============================================================================
router.post('/candidates/:id/assign-job', adminAuth, async (req, res) => {
  try {
    const db = await getDb()
    const candidateId = /^\d{1,10}$/.test(String(req.params.id)) ? Number(req.params.id) : 0
    const joborder_id = /^\d{1,10}$/.test(String(req.body?.joborder_id ?? '')) ? Number(req.body.joborder_id) : 0
    const { status } = req.body || {}

    if (!candidateId || !joborder_id) {
      return sendError(res, 'Informe o ID do candidato e o ID da vaga.', 400)
    }

    const initialStatus = status === undefined || status === null || status === '' ? 100 : Number(status)
    if (!Object.hasOwn(STATUS_MAP, initialStatus)) {
      return sendError(res, 'Etapa do processo seletivo inválida.', 400)
    }

    const [jobInfo] = await db.query('SELECT title, recruiter FROM joborder WHERE joborder_id = ?', [joborder_id])
    if (!jobInfo.length) return sendError(res, 'Vaga não encontrada.', 404)
    // Recrutador só vincula candidatos às próprias vagas (ou às sem recrutador)
    const { recruiter } = jobInfo[0]
    if ((req.adminUser?.access_level || 0) < 400 && recruiter && recruiter !== req.adminUser?.user_id) {
      return sendError(res, 'Você não tem permissão para vincular candidatos a esta vaga.', 403)
    }
    const [candidateRows] = await db.query('SELECT candidate_id FROM candidate WHERE candidate_id = ?', [candidateId])
    if (!candidateRows.length) return sendError(res, 'Candidato não encontrado.', 404)

    const [check] = await db.query(
      'SELECT candidate_joborder_id, status FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?',
      [candidateId, joborder_id]
    )

    const jobTitle = jobInfo[0].title || `#${joborder_id}`

    if (check.length > 0) {
      const existing = check[0]
      await db.query(
        'UPDATE candidate_joborder SET status = ?, date_modified = NOW() WHERE candidate_joborder_id = ?',
        [initialStatus, existing.candidate_joborder_id]
      )

      await db.query(
        `INSERT INTO candidate_joborder_status_history (
          candidate_id, joborder_id, date, status_from, status_to
        ) VALUES (?, ?, NOW(), ?, ?)`,
        [candidateId, joborder_id, existing.status || 0, initialStatus]
      )

      await db.query(
        `INSERT INTO activity (
          data_item_id, data_item_type, type, notes, date_created, entered_by
        ) VALUES (?, 100, 800, ?, NOW(), 1)`,
        [candidateId, `Etapa do candidato atualizada para status ${initialStatus} na vaga "${jobTitle}".`]
      )

      return sendSuccess(
        res,
        {
          candidate_joborder_id: existing.candidate_joborder_id,
        },
        `Candidato atualizado com sucesso na vaga "${jobTitle}"!`,
        200
      )
    }

    const [insRes] = await db.query(
      `INSERT INTO candidate_joborder (
        candidate_id, joborder_id, status, added_by, date_created, date_modified
      ) VALUES (?, ?, ?, 1, NOW(), NOW())`,
      [candidateId, joborder_id, initialStatus]
    )

    await db.query(
      `INSERT INTO candidate_joborder_status_history (
        candidate_id, joborder_id, date, status_from, status_to
      ) VALUES (?, ?, NOW(), 0, ?)`,
      [candidateId, joborder_id, initialStatus]
    )

    await db.query(
      `INSERT INTO activity (
        data_item_id, data_item_type, type, notes, date_created, entered_by
      ) VALUES (?, 100, 800, ?, NOW(), 1)`,
      [candidateId, `Candidato adicionado à vaga "${jobTitle}" a partir do Banco de Talentos.`]
    )

    return sendSuccess(
      res,
      {
        candidate_joborder_id: insRes.insertId,
      },
      `Candidato vinculado com sucesso à vaga "${jobTitle}"!`,
      201
    )
  } catch (err) {
    console.error('Erro ao vincular vaga:', err)
    return sendError(res, 'Erro ao vincular candidato à vaga.', 500)
  }
})

export default router
