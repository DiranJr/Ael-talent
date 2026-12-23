/**
 * A&L Talent — Utilitários, Formatadores e Helpers Centralizados
 */

import path from 'path'
import { educationStatusFor, emptyEducation } from '../src/utils/educationLevels.js'
import { isNoExperienceDeclared, sanitizeExperiences } from '../src/utils/experiences.js'
import { signPhotoToken } from './auth/tokens.js'

/** URL assinada da foto de perfil (ver signPhotoToken) */
export function photoUrl(attachmentId) {
  return `/api/attachments/${attachmentId}/download?p=${signPhotoToken(attachmentId)}`
}

/**
 * Mapeamento canônico dos status do pipeline de seleção do OpenCATS
 */
export const STATUS_MAP = {
  0: { label: 'Sem Status', color: 'gray' },
  100: { label: 'Novo / Recebido', color: 'blue' },
  200: { label: 'Contactado', color: 'teal' },
  250: { label: 'Candidato Respondeu', color: 'purple' },
  300: { label: 'Em Triagem', color: 'amber' },
  400: { label: 'Enviado ao Gestor', color: 'indigo' },
  500: { label: 'Entrevista', color: 'orange' },
  600: { label: 'Aprovado / Proposta', color: 'green' },
  650: { label: 'Banco de Talentos / Futuro', color: 'slate' },
  675: { label: 'Desistiu', color: 'red' },
  700: { label: 'Não Selecionado', color: 'red' },
  800: { label: 'Contratado', color: 'emerald' },
}

/**
 * Níveis de acesso da equipe do RH no OpenCATS `user.access_level`
 */
export const ACCESS_LEVEL = {
  RECRUITER: 200,
  ADMIN: 500,
  SUPER_ADMIN: 900,
}

/**
 * Condição SQL de "vaga publicada no portal". Segue a página de carreiras do
 * OpenCATS (public = 1, status Active e não oculta pelo administrador) e inclui
 * o status próprio do portal, 'Active-Share'. Assim, uma vaga encerrada ou
 * pausada no OpenCATS sai do portal mesmo que continue marcada como pública.
 * @param {string} alias alias da tabela joborder na consulta (opcional)
 */
/**
 * Middleware: garante que os campos de texto informados cheguem como string.
 * Campo repetido em multipart/urlencoded vira array, e o JSON aceita objetos: nesses
 * casos o valor é descartado e a validação da rota responde 400 (campo obrigatório)
 * em vez de quebrar em .trim(). Número e booleano viram texto. Vale para body e query.
 * Em rotas com upload, deve vir depois do multer (que preenche req.body).
 */
export function textFields(...keys) {
  return (req, _res, next) => {
    for (const source of [req.body, req.query]) {
      if (!source || typeof source !== 'object') continue
      for (const key of keys) {
        const value = source[key]
        if (value === undefined || value === null || typeof value === 'string') continue
        if (typeof value === 'number' || typeof value === 'boolean') source[key] = String(value)
        else delete source[key]
      }
    }
    next()
  }
}

/**
 * Anexo que pertence ao portal do candidato: o currículo (resume = 1) ou a foto de perfil
 * gravados PELO PORTAL, que ficam na raiz do diretório de upload (directory_name vazio).
 * Tudo o que o RH anexa pelo OpenCATS ganha directory_name e é documento interno, mesmo com
 * resume = 1 (o OpenCATS marca "Resume = Yes" por padrão ao anexar).
 * Quem chamar precisa selecionar directory_name: sem a coluna, o anexo não é do candidato.
 */
export function isCandidateOwnAttachment(att) {
  if (!att || !('directory_name' in att)) return false
  if (String(att.directory_name ?? '').trim() !== '') return false
  return Number(att.resume) === 1 || att.title === 'Foto de Perfil'
}

export function publishedJobSql(alias = '') {
  const p = alias ? `${alias}.` : ''
  // Ocultação administrativa do OpenCATS (is_admin_hidden) tira a vaga do portal em qualquer status
  return `(COALESCE(${p}is_admin_hidden, 0) = 0 AND (${p}status = 'Active-Share' OR (${p}public = 1 AND ${p}status = 'Active')))`
}

/** Mesma regra de publishedJobSql para uma linha já lida (status, public, is_admin_hidden) */
export function isJobPublished(job) {
  if (!job) return false
  if (Number(job.is_admin_hidden) === 1) return false
  return job.status === 'Active-Share' || (Number(job.public) === 1 && job.status === 'Active')
}

/**
 * Resolve o rótulo de papel a partir do access_level (3 níveis: Recrutador,
 * Administrador, Super Administrador)
 */
export function getUserRoleLabel(accessLevel) {
  const level = accessLevel || 0
  if (level >= ACCESS_LEVEL.SUPER_ADMIN) return 'Super Administrador'
  if (level >= ACCESS_LEVEL.ADMIN) return 'Administrador'
  return 'Recrutador'
}

/**
 * Normaliza um access_level solicitado para um dos 3 níveis válidos do sistema
 */
export function resolveAccessLevel(requested) {
  const level = parseInt(requested, 10) || 0
  if (level >= ACCESS_LEVEL.SUPER_ADMIN) return ACCESS_LEVEL.SUPER_ADMIN
  if (level >= ACCESS_LEVEL.ADMIN) return ACCESS_LEVEL.ADMIN
  return ACCESS_LEVEL.RECRUITER
}

/**
 * Helper padronizado para respostas de sucesso
 */
export function sendSuccess(res, payload = {}, message = '', statusCode = 200) {
  const reqId = res?.req?.id
  if (typeof payload === 'string') {
    return res.status(statusCode).json({
      success: true,
      message: payload,
      ...(reqId ? { request_id: reqId } : {}),
    })
  }
  return res.status(statusCode).json({
    success: true,
    ...(message ? { message } : {}),
    ...(reqId ? { request_id: reqId } : {}),
    ...payload,
  })
}

/**
 * Helper padronizado para respostas de erro
 */
export function sendError(
  res,
  message = 'Ocorreu um erro ao processar a solicitação.',
  statusCode = 500,
  details = null
) {
  const reqId = res?.req?.id
  const response = {
    success: false,
    error: message,
    message,
    ...(reqId ? { request_id: reqId } : {}),
  }
  if (details && process.env.NODE_ENV !== 'production') {
    response.details = details
  }
  return res.status(statusCode).json(response)
}

/** Nomes em disco dos anexos que serão substituídos (cláusula WHERE fixa, valores parametrizados) */
async function listStoredFiles(dbOrConn, where, params) {
  // FOR UPDATE: dentro da transação, trava as mesmas linhas que o DELETE seguinte vai remover
  // (trocas simultâneas não deixam arquivo sem registro). Erro aqui interrompe a troca.
  const [rows] = await dbOrConn.execute(`SELECT stored_filename FROM attachment WHERE ${where} FOR UPDATE`, params)
  return rows.map((row) => row.stored_filename).filter(Boolean)
}

/**
 * Salva anexo de currículo na tabela attachment do OpenCATS
 * @param {import('mysql2/promise').Connection|import('mysql2/promise').Pool} dbOrConn
 * @param {number} candidateId
 * @param {Express.Multer.File} file
 */
export async function saveCandidateAttachment(dbOrConn, candidateId, file, { isNewCandidate = false } = {}) {
  if (!file) return null

  const mimeType = file.mimetype || 'application/octet-stream'
  const fileSizeKb = Math.max(1, Math.round((file.size || 0) / 1024))
  const storedName = file.filename
  const originalName = file.originalname || file.filename

  // Remove currículos anteriores para manter apenas o mais recente (mesmo padrão de saveCandidatePhoto).
  // Os arquivos antigos são apagados do disco após a resposta de sucesso (cleanupUploadsOnFinish).
  // Só o currículo gravado pelo portal (na raiz do upload): anexos do RH/OpenCATS (com directory_name) ficam
  const oldResumeWhere =
    "data_item_id = ? AND data_item_type = 100 AND resume = 1 AND COALESCE(directory_name, '') = ''"
  // Candidato criado nesta mesma transação não tem anexo anterior. Pular a busca evita o bloqueio
  // de intervalo (gap lock) do FOR UPDATE, que fazia cadastros simultâneos entrarem em deadlock.
  if (!isNewCandidate) {
    file.replacedStoredFiles = await listStoredFiles(dbOrConn, oldResumeWhere, [candidateId])
    // Sem engolir erro: se o DELETE falhar, a operação inteira falha (rollback/500) e o
    // arquivo antigo não é apagado do disco enquanto a linha dele ainda existir.
    await dbOrConn.execute(`DELETE FROM attachment WHERE ${oldResumeWhere}`, [candidateId])
  }

  const [result] = await dbOrConn.execute(
    `
    INSERT INTO attachment (
      data_item_type,
      data_item_id,
      title,
      original_filename,
      stored_filename,
      content_type,
      resume,
      file_size_kb,
      md5_sum,
      md5_sum_text,
      date_created,
      date_modified
    ) VALUES (100, ?, ?, ?, ?, ?, 1, ?, '', '', NOW(), NOW())
  `,
    [candidateId, `Currículo — ${originalName}`, originalName, storedName, mimeType, fileSizeKb]
  )

  return result.insertId
}

/**
 * Salva anexo de foto de perfil na tabela attachment do OpenCATS e extra_field
 * @param {import('mysql2/promise').Connection|import('mysql2/promise').Pool} dbOrConn
 * @param {number} candidateId
 * @param {Express.Multer.File} file
 */
export async function saveCandidatePhoto(dbOrConn, candidateId, file, { isNewCandidate = false } = {}) {
  if (!file) return null

  const mimeType = file.mimetype || 'image/jpeg'
  const fileSizeKb = Math.max(1, Math.round((file.size || 0) / 1024))
  const storedName = file.filename
  const originalName = file.originalname || file.filename

  // Remove fotos anteriores para manter apenas a mais recente (arquivos apagados após o sucesso)
  // Só a foto de perfil do portal: outras imagens do candidato (documentos do RH, currículo em imagem) ficam
  const oldPhotoWhere =
    "data_item_id = ? AND data_item_type = 100 AND title = 'Foto de Perfil' AND resume = 0 AND COALESCE(directory_name, '') = ''"
  if (!isNewCandidate) {
    file.replacedStoredFiles = await listStoredFiles(dbOrConn, oldPhotoWhere, [candidateId])
    await dbOrConn.execute(`DELETE FROM attachment WHERE ${oldPhotoWhere}`, [candidateId])
  }

  const [result] = await dbOrConn.execute(
    `
    INSERT INTO attachment (
      data_item_type,
      data_item_id,
      title,
      original_filename,
      stored_filename,
      content_type,
      resume,
      file_size_kb,
      md5_sum,
      md5_sum_text,
      date_created,
      date_modified
    ) VALUES (100, ?, 'Foto de Perfil', ?, ?, ?, 0, ?, '', '', NOW(), NOW())
  `,
    [candidateId, originalName, storedName, mimeType, fileSizeKb]
  )

  await saveCandidateExtraField(dbOrConn, candidateId, 'Foto de Perfil', storedName)

  return result.insertId
}

/**
 * Salva ou atualiza um extra_field do candidato
 */
export async function saveCandidateExtraField(dbOrConn, candidateId, fieldName, value) {
  const [existing] = await dbOrConn.query(
    'SELECT extra_field_id FROM extra_field WHERE data_item_type = 100 AND data_item_id = ? AND field_name = ?',
    [candidateId, fieldName]
  )
  if (existing.length > 0) {
    await dbOrConn.execute('UPDATE extra_field SET value = ? WHERE extra_field_id = ?', [
      String(value || ''),
      existing[0].extra_field_id,
    ])
  } else {
    await dbOrConn.execute(
      'INSERT INTO extra_field (data_item_type, data_item_id, field_name, value) VALUES (100, ?, ?, ?)',
      [candidateId, fieldName, String(value || '')]
    )
  }
}

/**
 * Recupera extra_fields de um candidato como dicionário chave-valor
 * (Oculta campos confidenciais por padrão)
 */
export async function getCandidateExtraFields(dbOrConn, candidateId, includeSecrets = false) {
  const [rows] = await dbOrConn.query(
    'SELECT field_name, value FROM extra_field WHERE data_item_type = 100 AND data_item_id = ?',
    [candidateId]
  )
  const map = {}
  for (const r of rows) {
    if (!includeSecrets && r.field_name === 'Senha Hash') continue
    map[r.field_name] = r.value
  }
  return map
}

/**
 * Formata link direto para conversa no WhatsApp com texto de saudação
 */
export function formatWhatsAppUrl(phone, name = '') {
  if (!phone) return null
  const cleanPhone = String(phone).replace(/\D/g, '')
  if (cleanPhone.length < 10) return null

  let fullNumber = cleanPhone
  if (cleanPhone.length === 10 || cleanPhone.length === 11) {
    fullNumber = `55${cleanPhone}`
  }

  const greeting = name
    ? `Ol%C3%A1%20${encodeURIComponent(name.trim())},%20sou%20do%20RH%20da%20A%26L%20Engenharia!`
    : `Ol%C3%A1,%20sou%20do%20RH%20da%20A%26L%20Engenharia!`

  return `https://wa.me/${fullNumber}?text=${greeting}`
}

/**
 * Formata objeto completo do perfil do candidato para retorno da API
 */
export function formatCandidateProfile(c, extras = {}, apps = [], attachments = [], activities = []) {
  if (!c) return null

  let educations = []
  try {
    if (extras['Formacao Academica']) educations = JSON.parse(extras['Formacao Academica'])
  } catch {}
  if (!Array.isArray(educations)) educations = []
  // "Escolaridade" é o campo do OpenCATS (o RH pode alterá-lo lá): vale para a
  // 1ª formação. Sem lista de formações, monta a 1ª a partir dos campos simples.
  // Nunca inventa um nível: sem informação, a formação fica sem nível escolhido.
  const opencatsLevel = String(extras['Escolaridade'] ?? '').trim()
  if (!educations.length && (opencatsLevel || extras['Curso'])) {
    educations = [
      {
        level: opencatsLevel,
        course: extras['Curso'] || '',
        institution: extras['Instituicao de Ensino'] || '',
        year: extras['Ano de Conclusao'] || '',
        status: educationStatusFor(opencatsLevel),
      },
    ]
  } else if (
    educations.length &&
    opencatsLevel &&
    educations[0] &&
    typeof educations[0] === 'object' &&
    educations[0].level !== opencatsLevel
  ) {
    // Só na resposta (nada é gravado): situação recalculada para o nível vindo do OpenCATS
    educations[0] = { ...educations[0], level: opencatsLevel, status: educationStatusFor(opencatsLevel) }
  }

  // Experiência é opcional: sem histórico, a lista fica vazia (nenhum cartão ou dado é inventado)
  let experiences = []
  try {
    if (extras['Historico Profissional'])
      experiences = sanitizeExperiences(JSON.parse(extras['Historico Profissional']))
  } catch {
    // Histórico ilegível: mostra só o que está gravado de fato (cargo e empresa), sem período inventado.
    // O cargo desejado não conta como cargo ocupado.
    const role =
      extras['Ultimo Cargo'] && extras['Ultimo Cargo'] !== extras['Cargo Desejado'] ? extras['Ultimo Cargo'] : ''
    experiences = sanitizeExperiences([{ role, company: c.current_employer || '' }])
  }
  const experienceTime = typeof extras['Tempo de Experiencia'] === 'string' ? extras['Tempo de Experiencia'] : ''

  // Foto de Perfil: a do portal; na falta dela, a imagem mais recente que não seja currículo
  const isImage = (a) => typeof a.content_type === 'string' && a.content_type.startsWith('image/')
  const photoAtt =
    attachments.find((a) => a.title === 'Foto de Perfil' && isImage(a) && Number(a.resume) !== 1) ||
    attachments.find((a) => isImage(a) && Number(a.resume) !== 1)
  const photo_url = photoAtt ? photoUrl(photoAtt.attachment_id) : null

  // Currículo / anexo de documento atual (requer sessão para download — ver adminDownloadAttachmentHandler)
  const resumeAtt = attachments.find((a) => a.resume === 1)

  return {
    candidate_id: c.candidate_id,
    first_name: c.first_name,
    last_name: c.last_name,
    full_name: `${c.first_name || ''} ${c.last_name || ''}`.trim(),
    email: c.email1,
    phone: c.phone_cell,
    whatsapp_link: formatWhatsAppUrl(c.phone_cell, c.first_name),
    city: c.city,
    state: c.state,
    linkedin: c.web_site,
    current_employer: c.current_employer,
    desired_pay: c.desired_pay || '',
    interest_area: extras['Area de Interesse'] || '',
    desired_role: extras['Cargo Desejado'] || '',
    travel_availability: extras['Disponibilidade para Viagens'] || 'Total (Qualquer região)',
    driver_license: extras['CNH'] || 'Não possui',
    can_relocate: Boolean(c.can_relocate),
    // Sem valor padrão: ausência de informação não é "1 a 3 anos" nem "sem experiência"
    experience_years: experienceTime,
    no_experience: isNoExperienceDeclared(experienceTime) && experiences.length === 0,
    notes: c.notes || '',
    key_skills: c.key_skills
      ? c.key_skills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    source: c.source,
    photo_url,
    photo_attachment_id: photoAtt?.attachment_id || null,
    resume_attachment_id: resumeAtt?.attachment_id || null,
    resume_filename: resumeAtt?.original_filename || null,
    date_created: c.date_created,
    date_modified: c.date_modified,
    educations: educations.length ? educations : [emptyEducation()],
    experiences,
    extra_fields: extras,
    applications: apps,
    attachments,
    activities,
  }
}
