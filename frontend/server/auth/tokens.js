/**
 * A&L Talent — Gerenciamento de Tokens de Sessão e Recuperação
 */

import crypto from 'crypto'

const isProd = process.env.NODE_ENV === 'production'

const CANDIDATE_SECRET = process.env.SESSION_SECRET || 'ael_talent_candidate_secret_2024'
const ADMIN_SECRET = process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || 'ael_talent_admin_secret_2024'

if (isProd) {
  if (CANDIDATE_SECRET === 'ael_talent_candidate_secret_2024' || CANDIDATE_SECRET.length < 32) {
    console.error('❌ CRÍTICO: SESSION_SECRET fraco (< 32 chars) ou padrão detectado em ambiente de produção!')
    process.exit(1)
  }
  if (ADMIN_SECRET === 'ael_talent_admin_secret_2024' || ADMIN_SECRET.length < 32) {
    console.error('❌ CRÍTICO: ADMIN_SESSION_SECRET fraco (< 32 chars) ou padrão detectado em ambiente de produção!')
    process.exit(1)
  }
}

const CANDIDATE_EXP_MS = 30 * 24 * 60 * 60 * 1000 // 30 dias
const ADMIN_EXP_MS = 24 * 60 * 60 * 1000 // 24 horas

/**
 * Emite token assinado para o candidato
 */
export function signCandidateToken(payload) {
  const tokenData = {
    ...payload,
    exp: Date.now() + CANDIDATE_EXP_MS,
  }
  const data = Buffer.from(JSON.stringify(tokenData)).toString('base64url')
  const sig = crypto.createHmac('sha256', CANDIDATE_SECRET).update(data).digest('base64url')
  return `${data}.${sig}`
}

/**
 * Valida token do candidato de forma timing-safe
 */
export function verifyCandidateToken(token) {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [data, sig] = parts
  if (!data || !sig) return null

  const expectedSig = crypto.createHmac('sha256', CANDIDATE_SECRET).update(data).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null

  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
    if (!payload || typeof payload !== 'object') return null
    if (!payload.exp || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null
    if (!payload.candidate_id) return null
    return payload
  } catch {
    return null
  }
}

// Tokens do RH encerrados por logout, até expirarem naturalmente. Guarda só o
// hash do token. Fica em memória (a API roda em processo único): um reinício
// esvazia a lista, e o token volta a depender da expiração de 24h.
const revokedAdminTokens = new Map()

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex')

/**
 * Revoga um token do RH (logout). Espera um token já validado por verifyAdminToken.
 */
export function revokeAdminToken(token, exp) {
  const now = Date.now()
  for (const [hash, expiresAt] of revokedAdminTokens) {
    if (expiresAt < now) revokedAdminTokens.delete(hash)
  }
  revokedAdminTokens.set(hashToken(token), exp)
}

/**
 * Emite token assinado para o RH / Admin
 */
export function signAdminToken(payload) {
  const tokenData = {
    ...payload,
    // Identificador único: dois logins no mesmo milissegundo geram tokens distintos
    jti: crypto.randomUUID(),
    exp: Date.now() + ADMIN_EXP_MS,
  }
  const data = Buffer.from(JSON.stringify(tokenData)).toString('base64url')
  const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(data).digest('base64url')
  return `${data}.${sig}`
}

/**
 * Valida token administrativo de forma timing-safe
 */
export function verifyAdminToken(token) {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [data, sig] = parts
  if (!data || !sig) return null

  const expectedSig = crypto.createHmac('sha256', ADMIN_SECRET).update(data).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null

  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
    if (!payload || typeof payload !== 'object') return null
    if (!payload.exp || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null
    if (!payload.user_id) return null
    if (revokedAdminTokens.has(hashToken(token))) return null
    return payload
  } catch {
    return null
  }
}

const DOWNLOAD_TOKEN_TTL_MS = 3 * 60 * 1000 // 3 minutos
// Assinado com a mesma chave dos tokens de RH: o formato do payload (typ/subjectId/attachmentId,
// sem user_id/candidate_id) já o torna incompatível com verifyAdminToken/verifyCandidateToken —
// não pode ser reaproveitado em nenhuma outra rota autenticada.
const DOWNLOAD_SECRET = ADMIN_SECRET

/**
 * Emite um token de download de curta duração (3 min), válido para um único
 * anexo e um único solicitante — não deve ser reaproveitado em nenhuma outra
 * rota da API. Substitui o uso do token de sessão principal em URLs de
 * download (Fase 03 — Tokens temporários para download).
 * @param {{ subjectType: 'admin'|'candidate', subjectId: number, attachmentId: number }} params
 */
export function signDownloadToken({ subjectType, subjectId, attachmentId }) {
  const tokenData = {
    typ: 'dl',
    subjectType,
    subjectId,
    attachmentId,
    exp: Date.now() + DOWNLOAD_TOKEN_TTL_MS,
  }
  const data = Buffer.from(JSON.stringify(tokenData)).toString('base64url')
  const sig = crypto.createHmac('sha256', DOWNLOAD_SECRET).update(data).digest('base64url')
  return `${data}.${sig}`
}

/**
 * Valida um token de download: assinatura, expiração, tipo (`typ === 'dl'`)
 * e, opcionalmente, se corresponde ao `attachmentId` esperado da URL.
 */
export function verifyDownloadToken(token, expectedAttachmentId = null) {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [data, sig] = parts
  if (!data || !sig) return null

  const expectedSig = crypto.createHmac('sha256', DOWNLOAD_SECRET).update(data).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null

  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
    if (!payload || typeof payload !== 'object' || payload.typ !== 'dl') return null
    if (!payload.exp || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null
    if (!payload.attachmentId || !payload.subjectId || !payload.subjectType) return null
    if (expectedAttachmentId != null && payload.attachmentId !== expectedAttachmentId) return null
    return payload
  } catch {
    return null
  }
}

/**
 * Gera código de verificação de 6 dígitos para recuperação de senha e seu hash SHA-256
 * @returns {{ code: string, token: string, tokenHash: string, expiresAt: Date }}
 */
export function generateResetToken() {
  const code = crypto.randomInt(100000, 1000000).toString()
  const tokenHash = hashResetToken(code)
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000) // 15 minutos
  return { code, token: code, tokenHash, expiresAt }
}

/**
 * Calcula SHA-256 do código ou token de recuperação
 * @param {string} token
 * @returns {string}
 */
export function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token).trim()).digest('hex')
}
