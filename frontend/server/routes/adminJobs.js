/**
 * A&L Talent Admin — Gestão Completa de Vagas (Job Orders)
 */

import { getDb } from '../db.js'
import { publishedJobSql, sendError, sendSuccess } from '../helpers.js'
import { logger } from '../logger.js'

// Status aceitos em joborder.status: os do OpenCATS + 'Active-Share' (publicada no portal)
const VALID_JOB_STATUSES = new Set([
  'Active-Share',
  'Active',
  'On Hold',
  'Full',
  'Closed',
  'Canceled',
  'Upcoming',
  'Lead',
])

// Limites das colunas de joborder: varchar em caracteres, text em bytes
const JOB_VARCHAR_LIMITS = {
  title: { label: 'Título da vaga', max: 64 },
  type: { label: 'Regime de contratação', max: 64 },
  city: { label: 'Cidade', max: 64 },
  state: { label: 'UF', max: 64 },
}
const JOB_TEXT_LABELS = { description: 'Descrição da vaga', notes: 'Observações internas' }
const MAX_TEXT_BYTES = 65535
const MAX_OPENINGS = 9999

/** Erro de regra de negócio que já carrega o status HTTP da resposta */
class JobRequestError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

function parseJobId(value) {
  const id = /^\d+$/.test(String(value)) ? Number(value) : 0
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * Mesma regra da listagem: administradores (>= 400) acessam qualquer vaga;
 * recrutadores, apenas as próprias ou as sem recrutador designado.
 */
function canAccessJob(user, job) {
  if ((user?.access_level || 0) >= 400) return true
  return !job.recruiter || job.recruiter === user?.user_id
}

/** Valida os campos de texto presentes no corpo. Retorna a mensagem de erro ou null. */
function validateJobTexts(body) {
  for (const field of [...Object.keys(JOB_VARCHAR_LIMITS), ...Object.keys(JOB_TEXT_LABELS)]) {
    const value = body[field]
    if (value === undefined || value === null) continue
    const limit = JOB_VARCHAR_LIMITS[field]
    const label = limit?.label || JOB_TEXT_LABELS[field]
    if (typeof value !== 'string') return `${label}: valor inválido.`
    if (limit && [...value.trim()].length > limit.max) return `${label} deve ter no máximo ${limit.max} caracteres.`
    if (!limit && Buffer.byteLength(value.trim()) > MAX_TEXT_BYTES) return `${label}: texto longo demais.`
  }
  return null
}

/** Converte um ID opcional do corpo: vazio vira null; inválido gera erro 400 */
function parseOptionalId(value, label) {
  if (value === null || value === '' || value === 0 || value === '0') return null
  const id = parseJobId(value)
  if (!id) throw new JobRequestError(`${label} inválido(a).`, 400)
  return id
}

/** Resolve status/public somente quando o corpo os informa; caso contrário devolve {} (preserva os atuais) */
function resolvePublication({ is_public: isPublic, status }) {
  if (isPublic !== undefined && ![true, false, 1, 0].includes(isPublic)) {
    throw new JobRequestError('Informe is_public como verdadeiro ou falso.', 400)
  }
  if (status !== undefined && !VALID_JOB_STATUSES.has(status)) {
    throw new JobRequestError('Status de vaga inválido.', 400)
  }

  if (isPublic) return { status: 'Active-Share', public: 1 }
  if (isPublic !== undefined) {
    // O portal exibe toda vaga 'Active-Share': não pode ser o status de uma vaga não publicada
    if (status === 'Active-Share') {
      throw new JobRequestError('Uma vaga não publicada não pode ter o status Active-Share.', 400)
    }
    return { status: status || 'On Hold', public: 0 }
  }
  if (status !== undefined) return { status, public: status === 'Active-Share' ? 1 : 0 }
  return {}
}

/**
 * Busca a vaga com bloqueio de linha e aplica existência (404) e escopo (403).
 * Deve ser chamada dentro de uma transação.
 */
async function lockJobForUser(conn, id, user) {
  const [rows] = await conn.execute(
    `
    SELECT
      title, description, notes, type, status, public, city, state,
      company_department_id, recruiter, openings, openings_available
    FROM joborder
    WHERE joborder_id = ?
    FOR UPDATE
  `,
    [id]
  )
  if (!rows.length) throw new JobRequestError('Vaga não encontrada.', 404)
  if (!canAccessJob(user, rows[0])) {
    throw new JobRequestError('Você não tem permissão para acessar esta vaga.', 403)
  }
  return rows[0]
}

/**
 * GET /api/admin/jobs
 * Lista todas as vagas com contadores de candidatos, status detalhado e recrutador responsável
 */
export async function adminGetJobsHandler(req, res) {
  try {
    const db = await getDb()
    const { status = '', search = '', recruiter = '' } = req.query
    const user = req.adminUser || {}
    const isAdmin = (user.access_level || 0) >= 400

    let where = 'WHERE 1=1'
    const params = []

    // Regra: se não for admin, só pode ver vagas designadas para ele OU vagas sem recrutador designado
    if (!isAdmin && user.user_id) {
      where += ' AND (jo.recruiter = ? OR jo.recruiter IS NULL OR jo.recruiter = 0)'
      params.push(user.user_id)
    } else if (recruiter) {
      where += ' AND jo.recruiter = ?'
      params.push(parseInt(recruiter, 10))
    }

    if (status === 'active') {
      where += ` AND ${publishedJobSql('jo')}`
    } else if (status === 'closed') {
      where += " AND (jo.status = 'Closed' OR jo.status = 'Canceled')"
    } else if (status === 'hold') {
      where += " AND jo.status = 'On Hold'"
    }

    if (search) {
      where += ' AND (jo.title LIKE ? OR jo.city LIKE ? OR cd.name LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ?)'
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`)
    }

    const sql = `
      SELECT
        jo.joborder_id,
        jo.title,
        jo.description,
        jo.notes,
        jo.type,
        jo.status,
        jo.is_hot,
        jo.public,
        ${publishedJobSql('jo')} AS is_published,
        jo.city,
        jo.state,
        jo.openings,
        jo.openings_available,
        jo.recruiter AS recruiter_id,
        COALESCE(CONCAT(u.first_name, ' ', u.last_name), 'Não atribuído') AS recruiter_name,
        jo.date_created,
        jo.date_modified,
        jo.company_department_id,
        COALESCE(cd.name, '') AS department_name,
        c.name AS company_name,
        COUNT(cj.candidate_joborder_id) AS total_applicants,
        SUM(CASE WHEN cj.status = 100 THEN 1 ELSE 0 END) AS new_applicants
      FROM joborder jo
      LEFT JOIN company c ON jo.company_id = c.company_id
      LEFT JOIN company_department cd ON jo.company_department_id = cd.company_department_id
      LEFT JOIN user u ON jo.recruiter = u.user_id
      LEFT JOIN candidate_joborder cj ON jo.joborder_id = cj.joborder_id
      ${where}
      GROUP BY jo.joborder_id
      ORDER BY jo.date_modified DESC
    `

    const [rows] = await db.execute(sql, params)
    const jobs = rows.map((row) => ({ ...row, is_published: Boolean(row.is_published) }))
    return res.json({ success: true, jobs, total: jobs.length })
  } catch (err) {
    console.error('[/api/admin/jobs] Erro:', err.message)
    return sendError(res, 'Erro ao buscar vagas do painel.', 500)
  }
}

/**
 * GET /api/admin/jobs/:id
 * Detalhe completo da vaga para o formulário de edição (qualquer status)
 */
export async function adminGetJobHandler(req, res) {
  try {
    const id = parseJobId(req.params.id)
    if (!id) {
      return sendError(res, 'ID de vaga inválido.', 400)
    }

    const db = await getDb()
    const [rows] = await db.execute(
      `
      SELECT
        jo.joborder_id,
        jo.title,
        jo.description,
        jo.notes,
        jo.type,
        jo.status,
        jo.public,
        ${publishedJobSql('jo')} AS is_published,
        jo.city,
        jo.state,
        jo.openings,
        jo.openings_available,
        jo.recruiter,
        jo.recruiter AS recruiter_id,
        COALESCE(CONCAT(u.first_name, ' ', u.last_name), 'Não atribuído') AS recruiter_name,
        jo.date_created,
        jo.date_modified,
        jo.company_department_id,
        COALESCE(cd.name, '') AS department_name
      FROM joborder jo
      LEFT JOIN company_department cd ON jo.company_department_id = cd.company_department_id
      LEFT JOIN user u ON jo.recruiter = u.user_id
      WHERE jo.joborder_id = ?
      LIMIT 1
    `,
      [id]
    )

    if (!rows.length) {
      return sendError(res, 'Vaga não encontrada.', 404)
    }
    const { recruiter, ...row } = rows[0]
    const job = { ...row, is_published: Boolean(row.is_published) }
    if (!canAccessJob(req.adminUser, { recruiter })) {
      return sendError(res, 'Você não tem permissão para acessar esta vaga.', 403)
    }

    return res.json({ success: true, job })
  } catch (err) {
    console.error('[/api/admin/jobs/:id:GET] Erro:', err.message)
    return sendError(res, 'Erro ao buscar a vaga.', 500)
  }
}

/**
 * POST /api/admin/jobs
 * Cria nova vaga pelo painel do RH
 */
export async function adminCreateJobHandler(req, res) {
  try {
    const body = req.body || {}
    const { title, description, notes, type = 'Full Time', city = 'Parauapebas', state = 'PA', openings = 1 } = body
    const user = req.adminUser || {}

    const textError = validateJobTexts(body)
    if (textError) {
      return sendError(res, textError, 400)
    }
    if (!title?.trim()) {
      return sendError(res, 'Título da vaga é obrigatório.', 400)
    }
    if (!type?.trim()) {
      return sendError(res, 'Regime de contratação inválido.', 400)
    }

    // Mesma regra da edição. Sem is_public nem status, a vaga é publicada (padrão
    // do formulário); com is_public falso e sem status, fica pausada ('On Hold').
    const publication = resolvePublication(body)
    const { status: finalStatus, public: finalPublic } = publication.status
      ? publication
      : { status: 'Active-Share', public: 1 }

    const finalOpenings = typeof openings === 'string' ? parseJobId(openings.trim()) : openings
    if (!Number.isInteger(finalOpenings) || finalOpenings < 1 || finalOpenings > MAX_OPENINGS) {
      return sendError(res, `Número de vagas deve ser um inteiro entre 1 e ${MAX_OPENINGS}.`, 400)
    }
    const deptId = body.department_id === undefined ? null : parseOptionalId(body.department_id, 'Departamento')
    const userId = user.user_id
    const recruiterId =
      (body.recruiter_id === undefined ? null : parseOptionalId(body.recruiter_id, 'Recrutador')) || userId

    if (recruiterId !== userId && (user.access_level || 0) < 400) {
      return sendError(res, 'Apenas Administradores do RH podem atribuir a vaga a outro recrutador.', 403)
    }

    const db = await getDb()

    if (deptId) {
      const [departments] = await db.execute(
        'SELECT company_department_id FROM company_department WHERE company_department_id = ?',
        [deptId]
      )
      if (!departments.length) return sendError(res, 'Departamento não encontrado.', 400)
    }
    if (recruiterId !== userId) {
      const [recruiters] = await db.execute('SELECT user_id FROM user WHERE user_id = ? AND is_active = 1', [
        recruiterId,
      ])
      if (!recruiters.length) return sendError(res, 'Recrutador não encontrado ou inativo.', 400)
    }

    const [result] = await db.execute(
      `
      INSERT INTO joborder (
        title,
        description,
        notes,
        type,
        status,
        is_hot,
        public,
        city,
        state,
        country,
        company_id,
        company_department_id,
        recruiter,
        openings,
        openings_available,
        entered_by,
        owner,
        date_created,
        date_modified
      ) VALUES (
        ?, ?, ?, ?, ?, 1, ?, ?, ?, 'BR', 2, ?, ?, ?, ?, ?, ?, NOW(), NOW()
      )
    `,
      [
        title.trim(),
        description?.trim() || '',
        notes?.trim() || '',
        type.trim(),
        finalStatus,
        finalPublic,
        city?.trim() || '',
        state?.trim() || '',
        deptId,
        recruiterId,
        finalOpenings,
        finalOpenings,
        userId,
        userId,
      ]
    )

    logger.info('AUDIT: vaga criada', {
      requestId: req.id,
      extra: {
        action: 'job.create',
        joborder_id: result.insertId,
        title: title.trim(),
        status: finalStatus,
        recruiter_id: recruiterId,
        by_user_id: userId,
      },
    })

    return sendSuccess(
      res,
      { joborder_id: result.insertId, status: finalStatus, public: finalPublic },
      'Vaga criada com sucesso!',
      201
    )
  } catch (err) {
    if (err instanceof JobRequestError) return sendError(res, err.message, err.status)
    console.error('[/api/admin/jobs:POST] Erro:', err.message)
    return sendError(res, 'Erro ao criar vaga.', 500)
  }
}

/**
 * PUT /api/admin/jobs/:id
 * Atualiza vaga existente. Campos ausentes do corpo são preservados — inclusive
 * status/publicação, que só mudam quando is_public ou status são enviados.
 */
export async function adminUpdateJobHandler(req, res) {
  let conn
  try {
    const id = parseJobId(req.params.id)
    if (!id) {
      return sendError(res, 'ID de vaga inválido.', 400)
    }

    const body = req.body || {}
    const user = req.adminUser || {}

    const textError = validateJobTexts(body)
    if (textError) {
      return sendError(res, textError, 400)
    }
    if (!body.title?.trim()) {
      return sendError(res, 'Título da vaga é obrigatório.', 400)
    }
    if (body.type !== undefined && !body.type?.trim()) {
      return sendError(res, 'Regime de contratação inválido.', 400)
    }

    // Valores desejados: somente os campos presentes no corpo
    const next = { ...resolvePublication(body) }
    for (const field of ['title', 'description', 'notes', 'type', 'city', 'state']) {
      if (body[field] !== undefined) next[field] = body[field]?.trim() || ''
    }
    if (body.openings !== undefined) {
      const openings = typeof body.openings === 'string' ? parseJobId(body.openings.trim()) : body.openings
      if (!Number.isInteger(openings) || openings < 1 || openings > MAX_OPENINGS) {
        return sendError(res, `Número de vagas deve ser um inteiro entre 1 e ${MAX_OPENINGS}.`, 400)
      }
      next.openings = openings
    }
    if (body.department_id !== undefined) {
      next.company_department_id = parseOptionalId(body.department_id, 'Departamento')
    }
    // Recrutador vazio mantém o atual: perfis sem acesso à lista de usuários não o enviam preenchido
    const recruiterId = body.recruiter_id === undefined ? null : parseOptionalId(body.recruiter_id, 'Recrutador')
    if (recruiterId) next.recruiter = recruiterId

    const db = await getDb()
    conn = await db.getConnection()
    await conn.beginTransaction()

    const job = await lockJobForUser(conn, id, user)
    const changedFields = Object.keys(next).filter((field) => next[field] !== job[field])

    if (changedFields.includes('company_department_id') && next.company_department_id) {
      const [departments] = await conn.execute(
        'SELECT company_department_id FROM company_department WHERE company_department_id = ?',
        [next.company_department_id]
      )
      if (!departments.length) throw new JobRequestError('Departamento não encontrado.', 400)
    }

    if (changedFields.includes('recruiter')) {
      if ((user.access_level || 0) < 400 && next.recruiter !== user.user_id) {
        throw new JobRequestError('Apenas Administradores do RH podem transferir a vaga para outro recrutador.', 403)
      }
      const [recruiters] = await conn.execute('SELECT user_id FROM user WHERE user_id = ? AND is_active = 1', [
        next.recruiter,
      ])
      if (!recruiters.length) throw new JobRequestError('Recrutador não encontrado ou inativo.', 400)
    }

    const updates = Object.fromEntries(changedFields.map((field) => [field, next[field]]))
    if (changedFields.includes('openings')) {
      // As posições ainda abertas acompanham a variação do total, preservando as já preenchidas
      const available = job.openings_available ?? job.openings ?? 0
      updates.openings_available = Math.max(0, available + next.openings - (job.openings ?? 0))
    }

    const columns = Object.keys(updates)
    await conn.execute(
      `UPDATE joborder SET ${[...columns.map((column) => `${column} = ?`), 'date_modified = NOW()'].join(', ')} WHERE joborder_id = ?`,
      [...Object.values(updates), id]
    )
    await conn.commit()

    const finalStatus = next.status ?? job.status
    const finalPublic = next.public ?? job.public

    logger.info('AUDIT: vaga editada', {
      requestId: req.id,
      extra: {
        action: 'job.update',
        joborder_id: id,
        changed_fields: changedFields,
        status_from: job.status,
        status_to: finalStatus,
        by_user_id: user.user_id,
      },
    })

    return sendSuccess(
      res,
      { joborder_id: id, status: finalStatus, public: finalPublic },
      'Vaga atualizada com sucesso!'
    )
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {})
    if (err instanceof JobRequestError) return sendError(res, err.message, err.status)
    console.error('[/api/admin/jobs/:id:PUT] Erro:', err.message)
    return sendError(res, 'Erro ao atualizar vaga.', 500)
  } finally {
    if (conn) conn.release()
  }
}

/**
 * PATCH /api/admin/jobs/:id/status
 * Altera status rápido da vaga (Publicar, Pausar, Encerrar)
 */
export async function adminToggleJobStatusHandler(req, res) {
  let conn
  try {
    const id = parseJobId(req.params.id)
    const { action } = req.body || {}

    if (!id) {
      return sendError(res, 'ID de vaga inválido.', 400)
    }

    let newStatus = 'Active-Share'
    let newPublic = 1

    if (action === 'pause') {
      newStatus = 'On Hold'
      newPublic = 0
    } else if (action === 'close') {
      newStatus = 'Closed'
      newPublic = 0
    } else if (action === 'publish' || action === 'reopen') {
      newStatus = 'Active-Share'
      newPublic = 1
    } else {
      return sendError(res, 'Ação inválida. Use: publish, pause, close, reopen.', 400)
    }

    const db = await getDb()
    conn = await db.getConnection()
    await conn.beginTransaction()

    const job = await lockJobForUser(conn, id, req.adminUser)

    // Vaga ocultada pelo administrador no OpenCATS (is_admin_hidden) não aparece no portal em nenhum
    // status: publicar por aqui gravaria Active-Share e diria "publicada" sem a vaga aparecer
    if (newStatus === 'Active-Share') {
      const [[hidden]] = await conn.execute('SELECT is_admin_hidden FROM joborder WHERE joborder_id = ?', [id])
      if (Number(hidden?.is_admin_hidden) === 1) {
        throw new JobRequestError(
          'Esta vaga está oculta pelo administrador no OpenCATS. Reexiba-a no OpenCATS para publicá-la no portal.',
          409
        )
      }
    }

    await conn.execute(
      `
      UPDATE joborder SET
        status = ?,
        public = ?,
        date_modified = NOW()
      WHERE joborder_id = ?
    `,
      [newStatus, newPublic, id]
    )
    await conn.commit()

    logger.info('AUDIT: status de vaga alterado', {
      requestId: req.id,
      extra: {
        action: 'job.status_change',
        joborder_id: id,
        status_from: job.status,
        status_to: newStatus,
        by_user_id: req.adminUser?.user_id,
      },
    })

    return sendSuccess(
      res,
      { status: newStatus, public: newPublic },
      `Vaga ${newStatus === 'Active-Share' ? 'publicada' : newStatus === 'On Hold' ? 'pausada' : 'encerrada'} com sucesso!`
    )
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {})
    if (err instanceof JobRequestError) return sendError(res, err.message, err.status)
    console.error('[/api/admin/jobs/:id/status:PATCH] Erro:', err.message)
    return sendError(res, 'Erro ao alterar status da vaga.', 500)
  } finally {
    if (conn) conn.release()
  }
}

/**
 * DELETE /api/admin/jobs/:id
 * Exclui vaga e remove candidaturas vinculadas
 */
export async function adminDeleteJobHandler(req, res) {
  const user = req.adminUser || {}
  const isAdmin = (user.access_level || 0) >= 400
  if (!isAdmin) {
    return sendError(
      res,
      'Apenas Administradores do RH podem excluir vagas permanentemente. Recrutadores podem apenas pausar ou encerrar a vaga.',
      403
    )
  }

  let conn
  try {
    const id = parseInt(req.params.id)
    if (!id || isNaN(id)) {
      return sendError(res, 'ID de vaga inválido.', 400)
    }

    const db = await getDb()
    conn = await db.getConnection()
    await conn.beginTransaction()

    // Remove histórico e candidaturas vinculadas
    await conn.execute('DELETE FROM candidate_joborder_status_history WHERE joborder_id = ?', [id])
    await conn.execute('DELETE FROM candidate_joborder WHERE joborder_id = ?', [id])
    await conn.execute('DELETE FROM activity WHERE joborder_id = ?', [id])
    await conn.execute('DELETE FROM joborder WHERE joborder_id = ?', [id])

    await conn.commit()

    logger.info('AUDIT: vaga excluída', {
      requestId: req.id,
      extra: { action: 'job.delete', joborder_id: id, by_user_id: user.user_id },
    })

    return sendSuccess(res, {}, 'Vaga excluída com sucesso!')
  } catch (err) {
    if (conn) await conn.rollback()
    console.error('[/api/admin/jobs/:id:DELETE] Erro:', err.message)
    return sendError(res, 'Erro ao excluir vaga.', 500)
  } finally {
    if (conn) conn.release()
  }
}
