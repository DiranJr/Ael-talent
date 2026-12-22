/**
 * A&L Talent Admin — Rotas Gerais (Auth, Dashboard Stats, Departamentos)
 */

import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { hashAdminToken, revokeAdminToken, signAdminToken, verifyAdminToken } from '../auth/tokens.js'
import { getDb } from '../db.js'
import { getUserRoleLabel, publishedJobSql, sendError, sendSuccess } from '../helpers.js'
import { logger } from '../logger.js'

/**
 * Middleware de Autenticação para Rotas Administrativas (RH)
 *
 * Além de validar a assinatura/expiração do token, confirma contra o banco
 * que a conta continua ativa e que nenhuma credencial (senha ou nível de
 * acesso) mudou desde a emissão do token — isso revoga sessões antigas
 * imediatamente em vez de esperar a expiração natural de até 24h.
 */
/** Erro de sessão que já carrega o status HTTP da resposta */
export class AdminSessionError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

const REVOCATION_TABLE_MISSING =
  'Painel do RH indisponível: atualização do banco pendente (migração 006). Contate o suporte técnico.'

/**
 * Informa se o token foi encerrado por logout. A lista fica no banco, e não só
 * na memória, para continuar valendo depois de a API reiniciar. Sem a tabela
 * (migração 006 não aplicada) a sessão é recusada com 503: aceitar o token
 * reabriria sessões já encerradas.
 */
async function isAdminTokenRevoked(db, token) {
  try {
    const [rows] = await db.execute('SELECT 1 FROM ael_admin_session_revocation WHERE token_hash = ? LIMIT 1', [
      hashAdminToken(token),
    ])
    return rows.length > 0
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') {
      logger.error(
        'CRÍTICO: tabela ael_admin_session_revocation ausente. Aplique scripts/006_admin_session_revocation.sql.',
        {
          error: err,
        }
      )
      throw new AdminSessionError(REVOCATION_TABLE_MISSING, 503)
    }
    throw err
  }
}

/**
 * Confere no banco se a sessão do RH continua válida: token não encerrado por
 * logout, conta ativa, credenciais e nível de acesso inalterados.
 * Retorna a mensagem de recusa ou null. Lança AdminSessionError (503) se a
 * migração 006 não foi aplicada.
 */
export async function getAdminSessionError(db, payload, token) {
  if (!token) return 'Sessão administrativa expirada ou inválida.'
  if (await isAdminTokenRevoked(db, token)) return 'Sessão encerrada. Faça login novamente.'

  const [rows] = await db.execute(
    `SELECT access_level, is_active, credentials_changed_at FROM user WHERE user_id = ? LIMIT 1`,
    [payload.user_id]
  )

  if (!rows.length || !rows[0].is_active) {
    return 'Conta desativada ou não encontrada. Contate o Super Administrador.'
  }

  const current = rows[0]
  const tokenChangedAt = payload.credentials_changed_at || 0
  const dbChangedAt = current.credentials_changed_at ? new Date(current.credentials_changed_at).getTime() : 0

  if (tokenChangedAt < dbChangedAt || payload.access_level !== current.access_level) {
    return 'Sessão revogada por alteração de credenciais. Faça login novamente.'
  }
  return null
}

export async function adminAuth(req, res, next) {
  const authHeader = req.headers.authorization
  let token = null

  // Só pelo cabeçalho: token de sessão em URL acabaria em logs e no histórico do navegador
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1]
  }

  if (!token) {
    return sendError(res, 'Acesso restrito ao RH. Faça login.', 401)
  }

  const payload = verifyAdminToken(token)

  if (!payload) {
    return sendError(res, 'Sessão administrativa expirada ou inválida.', 401)
  }

  try {
    const db = await getDb()
    const sessionError = await getAdminSessionError(db, payload, token)
    if (sessionError) return sendError(res, sessionError, 401)

    req.adminUser = payload
    req.adminToken = token
    next()
  } catch (err) {
    if (err instanceof AdminSessionError) return sendError(res, err.message, err.status)
    console.error('[adminAuth] Erro ao validar sessão:', err.message)
    return sendError(res, 'Erro ao validar sessão administrativa.', 500)
  }
}

/**
 * POST /api/admin/login
 * Autentica usuário do RH utilizando Bcrypt (padrão).
 *
 * Contas antigas ainda com hash MD5 (legado OpenCATS) são aceitas por
 * exceção nesta única verificação e imediatamente migradas para Bcrypt —
 * a senha em texto puro já está disponível neste momento (o usuário acabou
 * de digitá-la), então o hash MD5 é substituído e não é mais necessário nos
 * próximos logins dessa conta. `credentials_changed_at` é atualizado junto,
 * o que também revoga qualquer sessão antiga dessa conta.
 */
export async function adminLoginHandler(req, res) {
  try {
    const { username, password } = req.body
    if (!username?.trim() || !password) {
      return sendError(res, 'Informe usuário e senha.', 400)
    }

    const db = await getDb()
    const [users] = await db.execute(
      `SELECT user_id, user_name, password, first_name, last_name, access_level, email, is_active, credentials_changed_at
       FROM user
       WHERE user_name = ?
       LIMIT 1`,
      [username.trim()]
    )

    if (!users.length) {
      logger.warn('AUDIT: falha de login administrativo (usuário inexistente)', {
        requestId: req.id,
        extra: { action: 'admin.login_failed', username: username.trim(), reason: 'not_found' },
      })
      return sendError(res, 'Usuário ou senha inválidos.', 401)
    }

    const user = users[0]

    if (!user.is_active) {
      logger.warn('AUDIT: falha de login administrativo (conta desativada)', {
        requestId: req.id,
        extra: { action: 'admin.login_failed', user_id: user.user_id, reason: 'inactive' },
      })
      return sendError(res, 'Esta conta está desativada. Contate o Super Administrador.', 401)
    }

    let passwordMatch = false
    let migratedFromMd5 = false

    // 1. Verificação Bcrypt (padrão do sistema)
    if (user.password.startsWith('$2y$') || user.password.startsWith('$2a$') || user.password.startsWith('$2b$')) {
      const normalizedHash = user.password.replace(/^\$2y\$/, '$2a$')
      passwordMatch = bcrypt.compareSync(password, normalizedHash)
    } else {
      // 2. Verificação MD5 com timingSafeEqual (legado OpenCATS) — exceção única de migração
      const md5Pass = crypto.createHash('md5').update(password).digest('hex')
      if (user.password.length === md5Pass.length) {
        passwordMatch = crypto.timingSafeEqual(Buffer.from(user.password, 'utf8'), Buffer.from(md5Pass, 'utf8'))
      }
      if (passwordMatch) migratedFromMd5 = true
    }

    if (!passwordMatch) {
      logger.warn('AUDIT: falha de login administrativo (senha incorreta)', {
        requestId: req.id,
        extra: { action: 'admin.login_failed', user_id: user.user_id, reason: 'bad_password' },
      })
      return sendError(res, 'Usuário ou senha inválidos.', 401)
    }

    let credentialsChangedAt = user.credentials_changed_at ? new Date(user.credentials_changed_at).getTime() : 0

    if (migratedFromMd5) {
      const rehashed = await bcrypt.hash(password, 10)
      const now = new Date()
      await db.execute(`UPDATE user SET password = ?, credentials_changed_at = ? WHERE user_id = ?`, [
        rehashed,
        now,
        user.user_id,
      ])
      credentialsChangedAt = now.getTime()
      console.warn(`[auth] Conta "${user.user_name}" migrada de MD5 para Bcrypt no login.`)
    }

    // Cria token assinado com expiração de 24h
    const token = signAdminToken({
      user_id: user.user_id,
      user_name: user.user_name,
      access_level: user.access_level,
      credentials_changed_at: credentialsChangedAt,
    })

    logger.info('AUDIT: login administrativo realizado', {
      requestId: req.id,
      extra: { action: 'admin.login', user_id: user.user_id, access_level: user.access_level },
    })

    return sendSuccess(
      res,
      {
        token,
        user: {
          id: user.user_id,
          user_id: user.user_id,
          username: user.user_name,
          name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.user_name,
          first_name: user.first_name,
          last_name: user.last_name,
          email: user.email || '',
          access_level: user.access_level,
          accessLevel: user.access_level,
          role: getUserRoleLabel(user.access_level),
          is_admin: user.access_level >= 400,
          is_super_admin: user.access_level >= 900,
        },
      },
      'Login realizado com sucesso!'
    )
  } catch (err) {
    console.error('[/api/admin/login] Erro:', err.message)
    return sendError(res, 'Erro no servidor de autenticação.', 500)
  }
}

/**
 * POST /api/admin/logout
 * Encerra a sessão atual: o token deixa de ser aceito imediatamente
 */
export async function adminLogoutHandler(req, res) {
  const { user_id: userId, exp } = req.adminUser
  // Vale na hora para este processo, mesmo que a gravação no banco falhe
  revokeAdminToken(req.adminToken, exp)
  try {
    const db = await getDb()
    await db.execute(
      'INSERT IGNORE INTO ael_admin_session_revocation (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [hashAdminToken(req.adminToken), userId, new Date(exp)]
    )
    // Tokens já expirados não precisam mais da lista
    await db.execute('DELETE FROM ael_admin_session_revocation WHERE expires_at < UTC_TIMESTAMP() LIMIT 1000')
  } catch (err) {
    logger.error('Falha ao gravar o encerramento da sessão do RH', { requestId: req.id, error: err })
    return sendError(res, 'Não foi possível encerrar a sessão no servidor. Tente novamente.', 500)
  }
  logger.info('AUDIT: logout administrativo realizado', {
    requestId: req.id,
    extra: { action: 'admin.logout', user_id: userId },
  })
  return sendSuccess(res, {}, 'Sessão encerrada com sucesso!')
}

/**
 * GET /api/admin/stats
 * Métricas do Dashboard do RH
 */
export async function adminStatsHandler(req, res) {
  try {
    const db = await getDb()
    const user = req.adminUser || {}
    const isAdmin = (user.access_level || 0) >= 400

    let jobScopeWhere = ''
    let appScopeWhere = ''
    const jobParams = []
    const appParams = []

    if (!isAdmin && user.user_id) {
      jobScopeWhere = ' AND (jo.recruiter = ? OR jo.recruiter IS NULL OR jo.recruiter = 0)'
      appScopeWhere = ' AND (jo.recruiter = ? OR jo.recruiter IS NULL OR jo.recruiter = 0)'
      jobParams.push(user.user_id)
      appParams.push(user.user_id)
    }

    // 1. Total de vagas ativas/publicadas
    const [[{ total_active_jobs }]] = await db.execute(
      `
      SELECT COUNT(*) AS total_active_jobs
      FROM joborder jo
      WHERE ${publishedJobSql('jo')} ${jobScopeWhere}
    `,
      jobParams
    )

    // 2. Total geral de vagas
    const [[{ total_jobs }]] = await db.execute(
      `
      SELECT COUNT(*) AS total_jobs
      FROM joborder jo
      WHERE 1=1 ${jobScopeWhere}
    `,
      jobParams
    )

    // 3. Total de candidatos cadastrados ativos
    const [[{ total_candidates }]] = await db.execute(`
      SELECT COUNT(*) AS total_candidates FROM candidate WHERE is_active = 1
    `)

    // 4. Candidaturas nos últimos 7 dias (candidatos ativos)
    const [[{ recent_applications }]] = await db.execute(
      `
      SELECT COUNT(*) AS recent_applications
      FROM candidate_joborder cj
      JOIN joborder jo ON cj.joborder_id = jo.joborder_id
      JOIN candidate c ON cj.candidate_id = c.candidate_id
      WHERE cj.date_created >= DATE_SUB(NOW(), INTERVAL 7 DAY)
        AND c.is_active = 1
        ${appScopeWhere}
    `,
      appParams
    )

    // 5. Últimas 6 candidaturas recebidas de candidatos ativos
    const [latestApplications] = await db.execute(
      `
      SELECT
        cj.candidate_joborder_id,
        cj.candidate_id,
        cj.joborder_id,
        cj.status AS status_code,
        cj.date_created,
        c.first_name,
        c.last_name,
        c.email1,
        c.phone_cell,
        c.city,
        c.state,
        jo.title AS job_title,
        att.attachment_id,
        att.original_filename
      FROM candidate_joborder cj
      JOIN candidate c ON cj.candidate_id = c.candidate_id
      JOIN joborder jo ON cj.joborder_id = jo.joborder_id
      LEFT JOIN attachment att ON att.attachment_id = (
        SELECT MAX(a_res.attachment_id) FROM attachment a_res
        WHERE a_res.data_item_type = 100 AND a_res.data_item_id = c.candidate_id AND a_res.resume = 1
      )
      WHERE c.is_active = 1 ${appScopeWhere}
      ORDER BY cj.date_created DESC
      LIMIT 6
    `,
      appParams
    )

    // 6. Vagas com mais candidaturas
    const [topJobs] = await db.execute(
      `
      SELECT
        jo.joborder_id,
        jo.title,
        jo.city,
        jo.state,
        jo.status,
        ${publishedJobSql('jo')} AS is_published,
        COALESCE(cd.name, 'Geral') AS department,
        COUNT(cj.candidate_joborder_id) AS total_applicants
      FROM joborder jo
      LEFT JOIN company_department cd ON jo.company_department_id = cd.company_department_id
      LEFT JOIN candidate_joborder cj ON jo.joborder_id = cj.joborder_id
      WHERE 1=1 ${jobScopeWhere}
      GROUP BY jo.joborder_id
      ORDER BY total_applicants DESC, jo.date_created DESC
      LIMIT 5
    `,
      jobParams
    )

    return res.json({
      metrics: {
        activeJobs: total_active_jobs,
        totalJobs: total_jobs,
        totalCandidates: total_candidates,
        recentApplications: recent_applications,
      },
      latestApplications,
      topJobs,
    })
  } catch (err) {
    console.error('[/api/admin/stats] Erro:', err.message)
    return sendError(res, 'Erro ao carregar estatísticas do dashboard.', 500)
  }
}

/**
 * GET /api/admin/departments
 * Lista departamentos e contagem de vagas vinculadas
 */
export async function adminGetDepartmentsHandler(req, res) {
  try {
    const db = await getDb()
    const [rows] = await db.execute(`
      SELECT
        cd.company_department_id,
        cd.name,
        cd.date_created,
        COUNT(jo.joborder_id) AS total_jobs
      FROM company_department cd
      LEFT JOIN joborder jo ON cd.company_department_id = jo.company_department_id
      GROUP BY cd.company_department_id
      ORDER BY cd.name ASC
    `)

    return res.json({ departments: rows })
  } catch (err) {
    console.error('[/api/admin/departments] Erro:', err.message)
    return sendError(res, 'Erro ao buscar departamentos.', 500)
  }
}

/**
 * POST /api/admin/departments
 * Cria novo departamento no OpenCATS
 */
export async function adminCreateDepartmentHandler(req, res) {
  try {
    const { name } = req.body
    if (!name?.trim()) {
      return sendError(res, 'Nome do departamento é obrigatório.', 400)
    }

    const db = await getDb()

    // Verifica se já existe
    const [existing] = await db.execute(`SELECT company_department_id FROM company_department WHERE name = ? LIMIT 1`, [
      name.trim(),
    ])

    if (existing.length > 0) {
      return sendError(res, 'Este departamento já está cadastrado.', 409)
    }

    const [result] = await db.execute(
      `
      INSERT INTO company_department (name, company_id, date_created, created_by)
      VALUES (?, 2, NOW(), 1)
    `,
      [name.trim()]
    )

    return sendSuccess(
      res,
      {
        department: {
          company_department_id: result.insertId,
          name: name.trim(),
        },
      },
      'Departamento criado com sucesso!',
      201
    )
  } catch (err) {
    console.error('[/api/admin/departments] Erro:', err.message)
    return sendError(res, 'Erro ao criar departamento.', 500)
  }
}

/**
 * DELETE /api/admin/departments/:id
 * Remove departamento se não tiver vagas ativas
 */
export async function adminDeleteDepartmentHandler(req, res) {
  try {
    const id = parseInt(req.params.id)
    if (!id || isNaN(id)) {
      return sendError(res, 'ID de departamento inválido.', 400)
    }

    const db = await getDb()

    // Desvincula vagas ou remove departamento
    await db.execute(`UPDATE joborder SET company_department_id = NULL WHERE company_department_id = ?`, [id])
    await db.execute(`DELETE FROM company_department WHERE company_department_id = ?`, [id])

    return sendSuccess(res, {}, 'Departamento removido com sucesso.')
  } catch (err) {
    console.error('[/api/admin/departments/:id] Erro:', err.message)
    return sendError(res, 'Erro ao excluir departamento.', 500)
  }
}
