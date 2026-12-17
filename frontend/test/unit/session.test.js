import { beforeEach, describe, expect, it, vi } from 'vitest'
import { revokeAdminToken, signAdminToken, verifyAdminToken } from '../../server/auth/tokens.js'

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
}

const api = await import('../../src/api.js')

const makeToken = (exp) => `${Buffer.from(JSON.stringify({ user_id: 1, exp })).toString('base64url')}.assinatura`
const valid = () => makeToken(Date.now() + 60_000)
const user = { user_id: 1, name: 'Usuária Teste', access_level: 500 }
const respond = (status, body) => Promise.resolve({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  store.clear()
  api.setAdminSessionExpiredHandler(null)
})

describe('Sessão do RH no navegador', () => {
  it('só considera a sessão com token e perfil carregados', () => {
    expect(api.hasValidAdminSession()).toBe(false)
    api.setAdminAuth(valid(), user)
    expect(api.hasValidAdminSession()).toBe(true)
    api.setAdminAuth(valid(), null)
    expect(api.hasValidAdminSession()).toBe(false)
  })

  it('não recusa o login quando o relógio do computador está adiantado', () => {
    api.setAdminAuth(makeToken(Date.now() - 1), user)
    expect(api.hasValidAdminSession()).toBe(true)
  })

  it('grava o token por último: outras abas já encontram o perfil ao serem avisadas', () => {
    const order = []
    const { setItem } = localStorage
    localStorage.setItem = (k, v) => {
      order.push(k)
      setItem(k, v)
    }
    api.setAdminAuth(valid(), user)
    localStorage.setItem = setItem
    expect(order).toEqual(['ael_admin_user', 'ael_admin_token'])
  })

  it('cancela requisições pendentes ao encerrar a sessão', async () => {
    globalThis.fetch = vi.fn(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('abort', 'AbortError')))
        })
    )
    api.setAdminAuth(valid(), user)
    const pending = api.adminGetStats().catch((err) => err)
    api.clearAdminAuth()
    expect(api.isSessionInterrupted(await pending)).toBe(true)
  })

  it('encerra a sessão e avisa quando o servidor responde 401', async () => {
    globalThis.fetch = vi.fn(() => respond(401, { message: 'Sessão expirada.' }))
    const onExpired = vi.fn()
    api.setAdminSessionExpiredHandler(onExpired)
    api.setAdminAuth(valid(), user)
    const err = await api.adminGetStats().catch((e) => e)
    expect(err.status).toBe(401)
    expect(api.getAdminToken()).toBeNull()
    expect(onExpired).toHaveBeenCalledOnce()
  })

  it('401 atrasado da sessão anterior não derruba o novo login', async () => {
    let release
    globalThis.fetch = vi.fn(() => new Promise((resolve) => (release = resolve)))
    const onExpired = vi.fn()
    api.setAdminSessionExpiredHandler(onExpired)
    api.setAdminAuth(makeToken(Date.now() + 60_000), user)
    const pending = api.adminGetStats().catch((e) => e)
    const newToken = makeToken(Date.now() + 120_000)
    api.setAdminAuth(newToken, user)
    release(await respond(401, {}))
    await pending
    expect(api.getAdminToken()).toBe(newToken)
    expect(onExpired).not.toHaveBeenCalled()
  })

  it('falha de rede e erro 403 não encerram a sessão', async () => {
    api.setAdminAuth(valid(), user)
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Load failed')))
    expect((await api.adminGetStats().catch((e) => e)).message).toContain('Não foi possível conectar')
    globalThis.fetch = vi.fn(() => respond(403, { message: 'Acesso restrito.' }))
    expect((await api.adminGetStats().catch((e) => e)).status).toBe(403)
    expect(api.hasValidAdminSession()).toBe(true)
  })

  it('senha errada no login não é tratada como sessão expirada', async () => {
    globalThis.fetch = vi.fn(() => respond(401, { message: 'Usuário ou senha inválidos.' }))
    const onExpired = vi.fn()
    api.setAdminSessionExpiredHandler(onExpired)
    const err = await api.adminLogin('x', 'y').catch((e) => e)
    expect(err.message).toBe('Usuário ou senha inválidos.')
    expect(onExpired).not.toHaveBeenCalled()
  })
})

describe('Revogação de token no logout (servidor)', () => {
  it('rejeita o token encerrado sem afetar outras sessões do mesmo usuário', () => {
    const payload = { user_id: 7, access_level: 500 }
    const a = signAdminToken(payload)
    const b = signAdminToken(payload)
    expect(a).not.toBe(b)
    revokeAdminToken(a, verifyAdminToken(a).exp)
    expect(verifyAdminToken(a)).toBeNull()
    expect(verifyAdminToken(b)?.user_id).toBe(7)
  })
})
