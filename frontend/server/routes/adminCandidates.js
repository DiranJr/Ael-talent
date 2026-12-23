/**
 * A&L Talent Admin — Gestão Completa de Candidatos & Triagem
 */

import fs from 'fs'
import path from 'path'
import { sanitizeEducations } from '../../src/utils/educationLevels.js'
import { sanitizeExperiences } from '../../src/utils/experiences.js'
import { getCandidateSessionError } from '../auth/candidateAuth.js'
import {
  signDownloadToken,
  verifyAdminToken,
  verifyCandidateToken,
  verifyDownloadToken,
  verifyPhotoToken,
} from '../auth/tokens.js'
import { getDb } from '../db.js'
import {
  formatWhatsAppUrl,
  getCandidateExtraFields,
  isCandidateOwnAttachment,
  photoUrl,
  STATUS_MAP,
  sendError,
  sendSuccess,
} from '../helpers.js'
import { logger } from '../logger.js'
import { UPLOAD_DIR } from '../upload.js'
import { AdminSessionError, getAdminSessionError } from './admin.js'

// Volume de anexos do OpenCATS (attachments/), montado somente leitura na API; opcional
const ATTACHMENTS_DIR = process.env.ATTACHMENTS_PATH ? path.resolve(process.env.ATTACHMENTS_PATH) : null
// Tipos exibidos no navegador; os demais são sempre baixados (Content-Disposition: attachment)
const INLINE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'])

/**
 * GET /api/admin/candidates
 * Lista todos os candidatos com dados da vaga, contato, currículo e recrutador
 */
export async function adminGetCandidatesHandler(req, res) {
  try {
    const db = await getDb()
    const { joborder_id, status, recruiter, search = '' } = req.query
    const user = req.adminUser || {}
    const isAdmin = (user.access_level || 0) >= 400

    let where = 'WHERE 1=1'
    const params = []

    // Regra: se não for admin, só pode ver candidatos de vagas designadas para ele OU vagas sem recrutador designado
    if (!isAdmin && user.user_id) {
      where += ' AND (jo.recruiter = ? OR jo.recruiter IS NULL OR jo.recruiter = 0)'
      params.push(user.user_id)
    } else if (recruiter) {
      where += ' AND jo.recruiter = ?'
      params.push(parseInt(recruiter, 10))
    }

    if (joborder_id) {
      where += ' AND cj.joborder_id = ?'
      params.push(parseInt(joborder_id, 10))
    }

    if (status) {
      where += ' AND cj.status = ?'
      params.push(parseInt(status, 10))
    }

    if (search) {
      where +=
        ' AND (c.first_name LIKE ? OR c.last_name LIKE ? OR c.email1 LIKE ? OR c.phone_cell LIKE ? OR c.city LIKE ? OR jo.title LIKE ?)'
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`)
    }

    const sql = `
      SELECT
        c.candidate_id,
        c.first_name,
        c.last_name,
        c.email1 AS email,
        c.phone_cell AS phone,
        c.city,
        c.state,
        c.notes,
        cj.candidate_joborder_id,
        cj.joborder_id,
        cj.status AS status_code,
        cj.date_created AS applied_at,
        cj.date_modified AS status_updated_at,
        jo.title AS job_title,
        jo.recruiter AS recruiter_id,
        COALESCE(CONCAT(u_rec.first_name, ' ', u_rec.last_name), 'Não atribuído') AS recruiter_name,
        COALESCE(cd.name, '') AS department_name,
        att.attachment_id,
        att.original_filename,
        att.file_size_kb,
        photo_att.photo_attachment_id
      FROM candidate_joborder cj
      JOIN candidate c ON cj.candidate_id = c.candidate_id
      JOIN joborder jo ON cj.joborder_id = jo.joborder_id
      LEFT JOIN user u_rec ON jo.recruiter = u_rec.user_id
      LEFT JOIN company_department cd ON jo.company_department_id = cd.company_department_id
      LEFT JOIN attachment att ON att.attachment_id = (
        SELECT MAX(a_res.attachment_id) FROM attachment a_res
        WHERE a_res.data_item_type = 100 AND a_res.data_item_id = c.candidate_id AND a_res.resume = 1
      )
      LEFT JOIN (
        SELECT data_item_id, MAX(attachment_id) as photo_attachment_id
        FROM attachment
        WHERE data_item_type = 100 AND resume = 0 AND content_type LIKE 'image/%'
        GROUP BY data_item_id
      ) photo_att ON photo_att.data_item_id = c.candidate_id
      ${where}
      ORDER BY cj.date_modified DESC, cj.date_created DESC
    `

    const [rows] = await db.execute(sql, params)

    const candidates = rows.map((c) => ({
      ...c,
      full_name: `${c.first_name} ${c.last_name}`.trim(),
      status_info: STATUS_MAP[c.status_code] || { label: `Status ${c.status_code}`, color: 'gray' },
      whatsapp_link: formatWhatsAppUrl(c.phone, c.first_name),
      photo_url: c.photo_attachment_id ? photoUrl(c.photo_attachment_id) : null,
    }))

    return res.json({
      success: true,
      candidates,
      total: candidates.length,
      statusMap: STATUS_MAP,
    })
  } catch (err) {
    console.error('[/api/admin/candidates] Erro:', err.message)
    return sendError(res, 'Erro ao buscar candidatos do painel.', 500)
  }
}

/**
 * GET /api/admin/candidates/:id
 * Detalhes completos de um candidato no contexto de um processo seletivo
 */
export async function adminGetCandidateDetailHandler(req, res) {
  try {
    const candidateId = parseInt(req.params.id)
    if (!candidateId || isNaN(candidateId)) {
      return sendError(res, 'ID de candidato inválido.', 400)
    }

    const db = await getDb()

    // 1. Dados cadastrais do candidato
    const [candRows] = await db.execute(
      `
      SELECT
        c.candidate_id,
        c.first_name,
        c.last_name,
        c.email1 AS email,
        c.phone_cell AS phone,
        c.phone_work,
        c.address,
        c.city,
        c.state,
        c.notes,
        c.key_skills,
        c.current_employer,
        c.current_pay,
        c.desired_pay,
        c.can_relocate,
        c.date_created,
        c.date_modified
      FROM candidate c
      WHERE c.candidate_id = ?
      LIMIT 1
    `,
      [candidateId]
    )

    if (candRows.length === 0) {
      return sendError(res, 'Candidato não encontrado.', 404)
    }

    const c = candRows[0]

    // 2. Extra fields estruturados
    const extraFields = await getCandidateExtraFields(db, candidateId)

    // Mesmos campos gravados pelo cadastro do Banco de Talentos (os nomes antigos nunca existiram no banco)
    let educations = []
    let experiences = []
    try {
      if (extraFields['Formacao Academica']) {
        educations = sanitizeEducations(JSON.parse(extraFields['Formacao Academica']))
      }
    } catch (_) {}
    try {
      if (extraFields['Historico Profissional']) {
        experiences = sanitizeExperiences(JSON.parse(extraFields['Historico Profissional']))
      }
    } catch (_) {}

    // 3. Anexos / Currículos
    const [attachments] = await db.execute(
      `
      SELECT
        attachment_id,
        original_filename,
        content_type,
        file_size_kb,
        date_created
      FROM attachment
      WHERE data_item_id = ? AND data_item_type = 100
      ORDER BY date_created DESC
    `,
      [candidateId]
    )

    // 4. Candidaturas e vagas associadas
    const [applications] = await db.execute(
      `
      SELECT
        cj.candidate_joborder_id,
        cj.joborder_id,
        cj.status AS status_code,
        cj.date_created AS applied_at,
        cj.date_modified AS status_updated_at,
        jo.title AS job_title,
        jo.city AS job_city,
        jo.state AS job_state,
        jo.recruiter AS recruiter_id,
        COALESCE(CONCAT(u.first_name, ' ', u.last_name), 'Não atribuído') AS recruiter_name,
        COALESCE(cd.name, '') AS department_name
      FROM candidate_joborder cj
      JOIN joborder jo ON cj.joborder_id = jo.joborder_id
      LEFT JOIN user u ON jo.recruiter = u.user_id
      LEFT JOIN company_department cd ON jo.company_department_id = cd.company_department_id
      WHERE cj.candidate_id = ?
      ORDER BY cj.date_created DESC
    `,
      [candidateId]
    )

    // 5. Histórico de atividades / anotações com autoria do recrutador
    const [activities] = await db.execute(
      `
      SELECT 
        a.activity_id, 
        a.notes, 
        a.date_created, 
        a.type,
        a.entered_by,
        COALESCE(CONCAT(u.first_name, ' ', u.last_name), 'Equipe RH') AS author_name
      FROM activity a
      LEFT JOIN user u ON a.entered_by = u.user_id
      WHERE a.data_item_id = ? AND a.data_item_type = 100
      ORDER BY a.date_created DESC
      LIMIT 30
    `,
      [candidateId]
    )

    return res.json({
      success: true,
      candidate: {
        ...c,
        full_name: `${c.first_name} ${c.last_name}`.trim(),
        whatsapp_link: formatWhatsAppUrl(c.phone, c.first_name),
        extra_fields: extraFields,
        educations,
        experiences,
        attachments,
        applications: applications.map((a) => ({
          ...a,
          status_info: STATUS_MAP[a.status_code] || { label: `Status ${a.status_code}`, color: 'gray' },
        })),
        activities,
      },
    })
  } catch (err) {
    console.error('[/api/admin/candidates/:id] Erro:', err.message)
    return sendError(res, 'Erro ao buscar detalhes do candidato.', 500)
  }
}

/**
 * PATCH /api/admin/candidates/:candidateId/jobs/:jobId/status
 * Altera status do candidato no pipeline do processo seletivo com registro de autoria do recrutador
 */
export async function adminUpdateCandidateStatusHandler(req, res) {
  try {
    const candidateId = parseInt(req.params.candidateId)
    const jobId = parseInt(req.params.jobId)
    const { status, note } = req.body

    const statusCode = parseInt(status)
    if (isNaN(statusCode) || isNaN(candidateId) || isNaN(jobId)) {
      return sendError(res, 'Dados inválidos para alteração de status.', 400)
    }
    // Somente as etapas do pipeline conhecidas pelo portal e pelo OpenCATS
    if (!Object.hasOwn(STATUS_MAP, statusCode)) {
      return sendError(res, 'Etapa do processo seletivo inválida.', 400)
    }
    if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 2000)) {
      return sendError(res, 'A observação deve ter no máximo 2000 caracteres.', 400)
    }

    const db = await getDb()
    const userId = req.adminUser?.user_id || 1
    const authorName = req.adminUser?.first_name
      ? `${req.adminUser.first_name} ${req.adminUser.last_name || ''}`.trim()
      : req.adminUser?.user_name || 'Recrutador(a)'

    // 1. Busca a candidatura e a vaga: o recrutador só altera candidatos das próprias
    // vagas (ou das sem recrutador), mesma regra de acesso às vagas no painel
    const [currentStatusRows] = await db.execute(
      `SELECT cj.status, jo.recruiter
       FROM candidate_joborder cj
       JOIN joborder jo ON jo.joborder_id = cj.joborder_id
       WHERE cj.candidate_id = ? AND cj.joborder_id = ? LIMIT 1`,
      [candidateId, jobId]
    )
    if (!currentStatusRows.length) {
      return sendError(res, 'Candidatura não encontrada.', 404)
    }
    const { recruiter } = currentStatusRows[0]
    if ((req.adminUser?.access_level || 0) < 400 && recruiter && recruiter !== req.adminUser?.user_id) {
      return sendError(res, 'Você não tem permissão para alterar candidatos desta vaga.', 403)
    }

    const statusFrom = currentStatusRows[0].status || 0

    // 2. Atualiza candidate_joborder
    await db.execute(
      `
      UPDATE candidate_joborder
      SET status = ?, date_modified = NOW()
      WHERE candidate_id = ? AND joborder_id = ?
    `,
      [statusCode, candidateId, jobId]
    )

    // 3. Registra na tabela nativa de histórico de status do OpenCATS
    await db
      .execute(
        `
      INSERT INTO candidate_joborder_status_history (
        candidate_id, joborder_id, date, status_from, status_to
      ) VALUES (?, ?, NOW(), ?, ?)
    `,
        [candidateId, jobId, statusFrom, statusCode]
      )
      .catch(() => {})

    const statusLabel = STATUS_MAP[statusCode]?.label || `Status ${statusCode}`

    // 4. Registra no histórico de atividades com autoria do recrutador autenticado
    const noteText = note?.trim()
      ? `[${authorName}] Status alterado para "${statusLabel}": ${note.trim()}`
      : `[${authorName}] Status do processo alterado para "${statusLabel}"`

    await db
      .execute(
        `
      INSERT INTO activity (
        data_item_type, data_item_id, joborder_id, entered_by,
        date_occurred, date_created, date_modified, type, notes
      ) VALUES (100, ?, ?, ?, NOW(), NOW(), NOW(), 800, ?)
    `,
        [candidateId, jobId, userId, noteText]
      )
      .catch(() => {})

    return sendSuccess(
      res,
      {
        statusCode,
        statusInfo: STATUS_MAP[statusCode],
        authorName,
      },
      `Candidato movido para "${statusLabel}".`
    )
  } catch (err) {
    console.error('[/api/admin/candidates/status] Erro:', err.message)
    return sendError(res, 'Erro ao atualizar status do candidato.', 500)
  }
}

/**
 * POST /api/admin/attachments/:id/download-token
 * POST /api/attachments/:id/download-token
 * Emite um token de download de curta duração (3 min, uso único, escopado a
 * este anexo) para quem já está autenticado (RH via Bearer, ou candidato via
 * Bearer) e tem permissão sobre o anexo solicitado. O GET de download deixa
 * de aceitar o token de sessão principal para documentos — apenas este token
 * temporário (Fase 03 — Tokens temporários para download).
 */
export async function mintAttachmentDownloadTokenHandler(req, res) {
  try {
    const id = parseInt(req.params.id)
    if (!id || isNaN(id)) {
      return sendError(res, 'ID de anexo inválido.', 400)
    }

    const authHeader = req.headers.authorization
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
    if (!token) {
      return sendError(res, 'Faça login para solicitar o download.', 401)
    }

    const admin = verifyAdminToken(token)
    const candidate = !admin ? verifyCandidateToken(token) : null
    if (!admin && !candidate) {
      return sendError(res, 'Sessão inválida ou expirada. Faça login novamente.', 401)
    }

    const db = await getDb()
    const sessionError = admin
      ? await getAdminSessionError(db, admin, token)
      : await getCandidateSessionError(db, candidate)
    if (sessionError) return sendError(res, sessionError, 401)

    const [rows] = await db.execute(
      `SELECT data_item_id, data_item_type, resume, title, directory_name FROM attachment WHERE attachment_id = ? LIMIT 1`,
      [id]
    )
    if (rows.length === 0) {
      return sendError(res, 'Anexo não encontrado.', 404)
    }
    // O portal só serve ao RH anexos de candidato (data_item_type 100): anexos de empresa, contato e
    // vaga do OpenCATS (contratos etc.) continuam acessíveis apenas pelo OpenCATS
    if (admin && Number(rows[0].data_item_type) !== 100) {
      return sendError(res, 'Anexo não encontrado.', 404)
    }

    // data_item_type 100 = candidato no OpenCATS; anexos de empresa/vaga/contato
    // com o mesmo número de registro não pertencem ao candidato
    // O candidato só baixa o próprio currículo ou foto: outros anexos do registro são documentos do RH
    const isOwnerCandidate =
      candidate &&
      rows[0].data_item_type === 100 &&
      candidate.candidate_id === rows[0].data_item_id &&
      isCandidateOwnAttachment(rows[0])
    if (!admin && !isOwnerCandidate) {
      return sendError(res, 'Você não tem permissão para baixar este anexo.', 403)
    }

    const download_token = signDownloadToken({
      subjectType: admin ? 'admin' : 'candidate',
      subjectId: admin ? admin.user_id : candidate.candidate_id,
      attachmentId: id,
    })

    if (admin) {
      logger.info('AUDIT: download de anexo/currículo solicitado pelo RH', {
        requestId: req.id,
        extra: {
          action: 'attachment.download_requested',
          attachment_id: id,
          candidate_id: rows[0].data_item_id,
          by_user_id: admin.user_id,
        },
      })
    }

    return sendSuccess(res, { download_token, expires_in: 180 })
  } catch (err) {
    if (err instanceof AdminSessionError) return sendError(res, err.message, err.status)
    console.error('[/attachments/:id/download-token] Erro:', err.message)
    return sendError(res, 'Erro ao gerar token de download.', 500)
  }
}

/**
 * GET /api/admin/attachments/:id/download
 * GET /api/attachments/:id/download
 * Baixa ou abre o anexo do candidato com verificação de Path Traversal.
 *
 * Fotos de perfil (resume = 0, imagem) permanecem acessíveis por ID para uso
 * simples em tags <img>. Currículos e demais documentos (resume = 1, ou
 * qualquer anexo que não seja imagem) exigem um token de download temporário
 * (`?dl=`, ver mintAttachmentDownloadTokenHandler) — o token de sessão
 * principal não é mais aceito aqui, evitando que ele circule em URLs/logs.
 */
export async function adminDownloadAttachmentHandler(req, res) {
  try {
    const id = parseInt(req.params.id)
    if (!id || isNaN(id)) {
      return sendError(res, 'ID de anexo inválido.', 400)
    }

    const db = await getDb()
    const [rows] = await db.execute(
      `
      SELECT original_filename, stored_filename, directory_name, content_type, resume, data_item_id, data_item_type, title
      FROM attachment
      WHERE attachment_id = ?
      LIMIT 1
    `,
      [id]
    )

    if (rows.length === 0) {
      return sendError(res, 'Anexo não encontrado.', 404)
    }

    const { original_filename, stored_filename, directory_name, content_type, resume, data_item_id, data_item_type } =
      rows[0]
    const isDocument = resume === 1 || !(content_type || '').startsWith('image/')

    if (!isDocument) {
      // Foto de perfil: exige o link assinado (?p=) emitido nas respostas autenticadas
      const photoGrant = verifyPhotoToken(req.query?.p, id)
      const dlGrant = req.query?.dl ? verifyDownloadToken(req.query.dl, id) : null
      if (!photoGrant && !dlGrant) {
        return sendError(res, 'Link da imagem expirado ou inválido. Recarregue a página.', 401)
      }
    }

    if (isDocument) {
      const dl = req.query?.dl || null
      const grant = dl ? verifyDownloadToken(dl, id) : null
      const isOwnerCandidate =
        grant?.subjectType === 'candidate' &&
        data_item_type === 100 &&
        grant.subjectId === data_item_id &&
        isCandidateOwnAttachment(rows[0])
      // RH: só anexos de candidato (ver emissão do token)
      const isAdminGrant = grant?.subjectType === 'admin' && Number(data_item_type) === 100

      if (!isAdminGrant && !isOwnerCandidate) {
        return sendError(res, 'Link de download expirado ou inválido. Solicite o download novamente.', 401)
      }
    }

    // Anexo do portal: raiz de UPLOAD_DIR. Anexo enviado pelo OpenCATS: attachments/<directory_name>/,
    // disponível quando o volume de anexos do OpenCATS estiver montado em ATTACHMENTS_PATH (somente leitura).
    // Proteção contra path traversal: o caminho final precisa ficar dentro da raiz escolhida.
    const fromOpenCats = Boolean(directory_name && String(directory_name).trim())
    if (fromOpenCats && !ATTACHMENTS_DIR) {
      return sendError(res, 'Este anexo foi enviado pelo OpenCATS. Abra-o pelo OpenCATS.', 404)
    }
    const root = fromOpenCats ? ATTACHMENTS_DIR : path.resolve(UPLOAD_DIR)
    const filePath = fromOpenCats
      ? path.resolve(root, String(directory_name), path.basename(stored_filename))
      : path.resolve(root, path.basename(stored_filename))

    if (!filePath.startsWith(root + path.sep)) {
      return sendError(res, 'Acesso negado ao arquivo.', 403)
    }

    if (!fs.existsSync(filePath)) {
      return sendError(res, 'Arquivo físico não encontrado no servidor de armazenamento.', 404)
    }

    // Só PDF e imagens raster abrem no navegador; o resto (DOC/DOCX, HTML, SVG enviados pelo
    // OpenCATS) é baixado, para nada ser interpretado na origem do portal
    const type = content_type || 'application/octet-stream'
    const disposition = INLINE_TYPES.has(type) ? 'inline' : 'attachment'
    const originalName = String(original_filename || 'curriculo.pdf').replace(/["\r\n]/g, '')
    const asciiName = originalName.normalize('NFD').replace(/[^\x20-\x7e]/g, '_')
    res.setHeader('Content-Type', type)
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(originalName)}`
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')

    // Falha de leitura (arquivo removido entre a checagem e a abertura, permissão) não pode
    // virar exceção sem tratamento: isso encerrava o processo da API
    const stream = fs.createReadStream(filePath)
    stream.on('error', (streamErr) => {
      logger.error(`Falha ao ler anexo ${id}: ${streamErr.code || streamErr.message}`, { requestId: req.id })
      if (!res.headersSent) sendError(res, 'Arquivo físico não encontrado no servidor de armazenamento.', 404)
      else res.destroy(streamErr)
    })
    // Download interrompido pelo cliente: fecha o arquivo (pipe não fecha a origem sozinho)
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy()
    })
    stream.pipe(res)
  } catch (err) {
    console.error('[/api/admin/attachments/download] Erro:', err.message)
    return sendError(res, 'Erro ao processar download do anexo.', 500)
  }
}
