/**
 * A&L Talent — Middleware de Autenticação do Candidato
 */

import { getDb } from '../db.js'
import { candidateTokenIssuedAt, verifyCandidateToken } from './tokens.js'

// Margem para pequenas diferenças de relógio entre a API e o banco
const CLOCK_TOLERANCE_S = 5

/**
 * Confere no banco se a sessão do candidato continua válida: cadastro ativo e
 * senha não alterada depois da emissão do token (troca ou redefinição de senha
 * encerra as sessões abertas em outros aparelhos). Retorna a mensagem de recusa ou null.
 * A comparação de datas é feita no SQL porque password_changed_at é gravado com NOW().
 */
export async function getCandidateSessionError(db, payload) {
  const issuedAtSeconds = Math.floor(candidateTokenIssuedAt(payload) / 1000) + CLOCK_TOLERANCE_S
  const [rows] = await db.execute(
    `SELECT c.is_active,
            (ca.password_changed_at IS NOT NULL AND ca.password_changed_at > FROM_UNIXTIME(?)) AS password_changed
     FROM candidate c
     LEFT JOIN candidate_auth ca ON ca.candidate_id = c.candidate_id
     WHERE c.candidate_id = ?
     LIMIT 1`,
    [issuedAtSeconds, payload.candidate_id]
  )
  if (!rows.length || !rows[0].is_active) return 'Cadastro não encontrado ou inativo. Faça login novamente.'
  if (Number(rows[0].password_changed)) return 'Sua senha foi alterada. Faça login novamente.'
  return null
}

export async function candidateAuth(req, res, next) {
  const authHeader = req.headers.authorization
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Sessão expirada ou não autenticado.' })
  }

  const token = authHeader.split(' ')[1]
  const payload = verifyCandidateToken(token)

  if (!payload?.candidate_id) {
    return res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' })
  }

  try {
    const sessionError = await getCandidateSessionError(await getDb(), payload)
    if (sessionError) return res.status(401).json({ error: sessionError })
  } catch (err) {
    console.error('[candidateAuth] Erro ao validar sessão:', err.message)
    return res.status(500).json({ error: 'Erro ao validar a sessão. Tente novamente.' })
  }

  req.candidate = payload
  next()
}
