/**
 * A&L Talent — Rotas de Gestão de Usuários e Recrutadores do RH
 * Apenas Super Administradores (access_level >= 900) podem visualizar, cadastrar,
 * editar e excluir usuários. Administradores comuns (500) e Recrutadores (200)
 * não têm acesso a este módulo.
 */

import bcrypt from 'bcryptjs'
import { Router } from 'express'
import { getDb } from '../db.js'
import { getUserRoleLabel, resolveAccessLevel, sendError, sendSuccess } from '../helpers.js'
import { logger } from '../logger.js'

const router = Router()

// Middleware de verificação de permissão de Super Admin
function requireSuperAdmin(req, res, next) {
  const accessLevel = req.adminUser?.access_level || 0
  if (accessLevel < 900) {
    return sendError(res, 'Acesso restrito. Apenas o Super Administrador pode gerenciar usuários.', 403)
  }
  next()
}

// Toda a gestão de usuários (listar, criar, editar, excluir) é exclusiva do Super Admin
router.use(requireSuperAdmin)

/**
 * GET /api/admin/users
 * Lista todos os usuários do RH (Super Admin, Administradores e Recrutadores) com contagem de vagas
 */
router.get('/', async (req, res) => {
  const db = await getDb()
  try {
    const [users] = await db.query(`
      SELECT
        u.user_id,
        u.user_name,
        u.first_name,
        u.last_name,
        CONCAT(u.first_name, ' ', u.last_name) AS full_name,
        u.email,
        u.title,
        u.access_level,
        u.is_active,
        u.phone_work,
        u.phone_cell,
        (SELECT COUNT(*) FROM joborder j WHERE j.recruiter = u.user_id AND j.status = 'Active-Share') AS active_jobs_count,
        (SELECT COUNT(*) FROM joborder j WHERE j.recruiter = u.user_id) AS total_jobs_count
      FROM user u
      WHERE u.is_test_user = 0
      ORDER BY u.is_active DESC, u.access_level DESC, u.first_name ASC
    `)

    const formattedUsers = users.map((u) => ({
      ...u,
      role: getUserRoleLabel(u.access_level),
      is_admin: u.access_level >= 400,
      is_super_admin: u.access_level >= 900,
    }))

    return sendSuccess(res, { users: formattedUsers })
  } catch (err) {
    console.error('Erro ao listar usuários:', err)
    return sendError(res, 'Erro ao buscar usuários do RH.', 500)
  }
})

/**
 * POST /api/admin/users
 * Cadastra novo usuário/recrutador
 */
router.post('/', async (req, res) => {
  const { user_name, first_name, last_name, email, password, title, access_level = 200 } = req.body

  if (!user_name || !first_name || !last_name || !password) {
    return sendError(res, 'Preencha usuário, nome, sobrenome e senha obrigatórios.', 400)
  }

  if (password.length < 8) {
    return sendError(res, 'A senha deve conter no mínimo 8 caracteres.', 400)
  }

  const cleanUserName = user_name.trim().toLowerCase()
  const cleanEmail = (email || '').trim().toLowerCase()
  const db = await getDb()

  try {
    // Verifica duplicidade de username
    const [existing] = await db.query('SELECT user_id FROM user WHERE user_name = ?', [cleanUserName])
    if (existing.length > 0) {
      return sendError(res, 'Já existe um usuário com este login de acesso.', 409)
    }

    const hashedPassword = await bcrypt.hash(password, 10)
    const level = resolveAccessLevel(access_level)
    const defaultTitle = level >= 900 ? 'Super Administrador' : level >= 400 ? 'Administrador de RH' : 'Recrutador(a)'

    const [result] = await db.query(
      `
      INSERT INTO user (
        user_name, first_name, last_name, email, password,
        title, access_level, can_change_password, is_test_user
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0)
    `,
      [
        cleanUserName,
        first_name.trim(),
        last_name.trim(),
        cleanEmail || null,
        hashedPassword,
        title?.trim() || defaultTitle,
        level,
      ]
    )

    logger.info('AUDIT: usuário administrativo criado', {
      requestId: req.id,
      extra: {
        action: 'user.create',
        new_user_id: result.insertId,
        access_level: level,
        by_user_id: req.adminUser?.user_id,
      },
    })

    return sendSuccess(
      res,
      {
        user_id: result.insertId,
        user_name: cleanUserName,
        full_name: `${first_name.trim()} ${last_name.trim()}`,
        role: getUserRoleLabel(level),
      },
      'Usuário criado com sucesso!',
      201
    )
  } catch (err) {
    console.error('Erro ao cadastrar usuário:', err)
    return sendError(res, 'Erro ao criar usuário do RH.', 500)
  }
})

/**
 * PUT /api/admin/users/:id
 * Atualiza dados ou redefine senha do usuário
 */
router.put('/:id', async (req, res) => {
  const userId = parseInt(req.params.id, 10)
  const { first_name, last_name, email, title, access_level, password } = req.body

  if (!userId) {
    return sendError(res, 'ID de usuário inválido.', 400)
  }

  const db = await getDb()

  try {
    const [userRows] = await db.query('SELECT user_id, user_name, access_level FROM user WHERE user_id = ?', [userId])
    if (userRows.length === 0) {
      return sendError(res, 'Usuário não encontrado.', 404)
    }

    const updates = []
    const params = []
    let touchesCredentials = false

    if (first_name) {
      updates.push('first_name = ?')
      params.push(first_name.trim())
    }
    if (last_name) {
      updates.push('last_name = ?')
      params.push(last_name.trim())
    }
    if (email !== undefined) {
      updates.push('email = ?')
      params.push(email?.trim().toLowerCase() || null)
    }
    if (title !== undefined) {
      updates.push('title = ?')
      params.push(title?.trim() || null)
    }
    if (access_level !== undefined) {
      if (userId === req.adminUser?.user_id && resolveAccessLevel(access_level) < 900) {
        return sendError(res, 'Você não pode rebaixar seu próprio nível de Super Administrador.', 400)
      }
      const newLevel = resolveAccessLevel(access_level)
      updates.push('access_level = ?')
      params.push(newLevel)
      // O formulário sempre envia o nível: só uma mudança real de permissão encerra as sessões do usuário
      if (Number(userRows[0]?.access_level) !== newLevel) touchesCredentials = true
    }
    if (password && password.trim()) {
      if (password.trim().length < 8) {
        return sendError(res, 'A nova senha deve ter no mínimo 8 caracteres.', 400)
      }
      const hashedPassword = await bcrypt.hash(password.trim(), 10)
      updates.push('password = ?')
      params.push(hashedPassword)
      touchesCredentials = true
    }

    if (updates.length === 0) {
      return sendError(res, 'Nenhum dado informado para atualização.', 400)
    }

    // Alterar senha ou nível de acesso revoga imediatamente qualquer sessão
    // já emitida para esta conta (ver adminAuth em routes/admin.js)
    if (touchesCredentials) {
      updates.push('credentials_changed_at = ?')
      params.push(new Date())
    }

    params.push(userId)
    await db.query(`UPDATE user SET ${updates.join(', ')} WHERE user_id = ?`, params)

    if (touchesCredentials) {
      logger.info('AUDIT: credenciais/nível de acesso de usuário alterados', {
        requestId: req.id,
        extra: {
          action: 'user.credentials_changed',
          target_user_id: userId,
          access_level_changed: access_level !== undefined,
          password_changed: Boolean(password && password.trim()),
          by_user_id: req.adminUser?.user_id,
        },
      })
    }

    return sendSuccess(res, { user_id: userId }, 'Usuário atualizado com sucesso!')
  } catch (err) {
    console.error('Erro ao atualizar usuário:', err)
    return sendError(res, 'Erro ao atualizar usuário.', 500)
  }
})

/**
 * PATCH /api/admin/users/:id/status
 * Ativa ou desativa uma conta sem excluí-la (soft-delete). Uma conta
 * desativada é bloqueada no login e tem qualquer sessão ativa revogada
 * imediatamente pelo adminAuth.
 */
router.patch('/:id/status', async (req, res) => {
  const userId = parseInt(req.params.id, 10)
  const { is_active } = req.body

  if (!userId) {
    return sendError(res, 'ID de usuário inválido.', 400)
  }
  if (typeof is_active !== 'boolean' && is_active !== 0 && is_active !== 1) {
    return sendError(res, 'Informe is_active como verdadeiro ou falso.', 400)
  }
  if (userId === req.adminUser?.user_id) {
    return sendError(res, 'Você não pode desativar sua própria conta.', 400)
  }

  const active = is_active === true || is_active === 1 ? 1 : 0
  const db = await getDb()

  try {
    const [userRows] = await db.query('SELECT user_id FROM user WHERE user_id = ?', [userId])
    if (userRows.length === 0) {
      return sendError(res, 'Usuário não encontrado.', 404)
    }

    await db.query('UPDATE user SET is_active = ?, credentials_changed_at = ? WHERE user_id = ?', [
      active,
      new Date(),
      userId,
    ])

    logger.info('AUDIT: status de usuário administrativo alterado', {
      requestId: req.id,
      extra: {
        action: active ? 'user.reactivate' : 'user.deactivate',
        target_user_id: userId,
        by_user_id: req.adminUser?.user_id,
      },
    })

    return sendSuccess(
      res,
      { user_id: userId, is_active: Boolean(active) },
      active ? 'Usuário reativado com sucesso!' : 'Usuário desativado com sucesso!'
    )
  } catch (err) {
    console.error('Erro ao alterar status do usuário:', err)
    return sendError(res, 'Erro ao alterar status do usuário.', 500)
  }
})

/**
 * DELETE /api/admin/users/:id
 * Remove usuário definitivamente (impede excluir o próprio usuário autenticado).
 * Para bloquear acesso sem perder o histórico, prefira PATCH /:id/status.
 */
router.delete('/:id', async (req, res) => {
  const userId = parseInt(req.params.id, 10)
  const currentUserId = req.adminUser?.user_id

  if (!userId) {
    return sendError(res, 'ID de usuário inválido.', 400)
  }

  if (userId === currentUserId) {
    return sendError(res, 'Você não pode excluir sua própria conta de administrador.', 400)
  }

  const db = await getDb()

  try {
    // Reatribui vagas ativas para o admin principal (ID 1) antes de excluir
    await db.query('UPDATE joborder SET recruiter = 1 WHERE recruiter = ?', [userId])
    await db.query('DELETE FROM user WHERE user_id = ?', [userId])

    logger.info('AUDIT: usuário administrativo excluído permanentemente', {
      requestId: req.id,
      extra: { action: 'user.delete', target_user_id: userId, by_user_id: currentUserId },
    })

    return sendSuccess(res, { user_id: userId }, 'Usuário removido com sucesso!')
  } catch (err) {
    console.error('Erro ao excluir usuário:', err)
    return sendError(res, 'Erro ao remover usuário.', 500)
  }
})

export default router
