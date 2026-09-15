import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  generateRequestId,
  registerTalentPool,
  submitApplication,
  submitFormDataWithResilience,
} from '../../src/api.js'

describe('Resiliência de Rede Móvel Instável no Envio de Candidatura', () => {
  let originalFetch
  let mockStorage = {}
  let hadNavigator = false
  let originalOnLineDesc = null
  let createdMockNavigator = false

  function setNavigatorOnLine(val) {
    if (typeof globalThis.navigator === 'undefined' || globalThis.navigator === null) {
      createdMockNavigator = true
      Object.defineProperty(globalThis, 'navigator', {
        value: { onLine: val },
        configurable: true,
        writable: true,
        enumerable: true,
      })
    } else {
      Object.defineProperty(globalThis.navigator, 'onLine', {
        value: val,
        configurable: true,
        writable: true,
      })
    }
  }

  beforeEach(() => {
    originalFetch = globalThis.fetch
    hadNavigator = typeof globalThis.navigator !== 'undefined' && globalThis.navigator !== null
    createdMockNavigator = false
    originalOnLineDesc = null

    if (hadNavigator) {
      try {
        originalOnLineDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine')
      } catch {
        originalOnLineDesc = null
      }
    } else {
      // Cria navigator padrão para o teste se não existir no ambiente Node puro
      setNavigatorOnLine(true)
    }

    mockStorage = {}
    globalThis.localStorage = {
      getItem: (k) => mockStorage[k] || null,
      setItem: (k, v) => {
        mockStorage[k] = String(v)
      },
      removeItem: (k) => {
        delete mockStorage[k]
      },
      clear: () => {
        mockStorage = {}
      },
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch

    if (createdMockNavigator) {
      try {
        delete globalThis.navigator
      } catch {
        try {
          Object.defineProperty(globalThis, 'navigator', {
            value: undefined,
            configurable: true,
            writable: true,
          })
        } catch {}
      }
    } else if (hadNavigator && globalThis.navigator) {
      if (originalOnLineDesc) {
        try {
          Object.defineProperty(globalThis.navigator, 'onLine', originalOnLineDesc)
        } catch {
          globalThis.navigator.onLine = true
        }
      } else {
        try {
          delete globalThis.navigator.onLine
        } catch {
          try {
            Object.defineProperty(globalThis.navigator, 'onLine', {
              value: true,
              configurable: true,
              writable: true,
            })
          } catch {}
        }
      }
    }

    vi.restoreAllMocks()
  })

  it('deve gerar requestId único em formato UUID v4 ou similar', () => {
    const id1 = generateRequestId()
    const id2 = generateRequestId()
    expect(id1).toBeTruthy()
    expect(id2).toBeTruthy()
    expect(id1).not.toBe(id2)
    expect(typeof id1).toBe('string')
    expect(id1.length).toBeGreaterThanOrEqual(16)
  })

  it('deve enviar x-request-id no cabeçalho e NÃO definir Content-Type manual', async () => {
    let capturedHeaders = null
    globalThis.fetch = vi.fn().mockImplementation((_url, options) => {
      capturedHeaders = options.headers
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true }),
      })
    })

    const formData = new FormData()
    formData.append('test', '123')

    const res = await submitFormDataWithResilience('/talent-pool/register', formData)

    expect(res).toEqual({ success: true })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(capturedHeaders).toBeDefined()
    expect(capturedHeaders['x-request-id']).toBeDefined()
    expect(capturedHeaders['Content-Type']).toBeUndefined()
  })

  it('deve registrar apenas o requestId de forma segura no console em ambiente de dev', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    })

    const formData = new FormData()
    formData.append('email', 'candidato@sigiloso.com')
    formData.append('phone', '(94) 99123-4567')

    await submitFormDataWithResilience('/talent-pool/register', formData)

    expect(debugSpy).toHaveBeenCalled()
    const callArgs = debugSpy.mock.calls.flat().join(' ')
    expect(callArgs).toContain('registration_request_id')
    expect(callArgs).not.toContain('candidato@sigiloso.com')
    expect(callArgs).not.toContain('(94) 99123-4567')
  })

  it('deve identificar quando o navegador está offline (navigator.onLine === false)', async () => {
    setNavigatorOnLine(false)

    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData)
    ).rejects.toThrow('Você está sem conexão com a internet.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('deve identificar oscilação de rede se fetch falhar com navigator.onLine === true', async () => {
    setNavigatorOnLine(true)

    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData)
    ).rejects.toThrow('Sua conexão oscilou durante o envio.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('deve tratar timeout controlado com mensagem específica', async () => {
    globalThis.fetch = vi.fn().mockImplementation((_url, options) => {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted.')
          err.name = 'AbortError'
          reject(err)
        })
      })
    })

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData, { timeoutMs: 50 })
    ).rejects.toThrow('O envio demorou mais que o esperado.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('deve retornar mensagem amigável para HTTP 413 (Payload Too Large)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 413,
      json: async () => ({ message: 'Payload Too Large' }),
    })

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData)
    ).rejects.toThrow('O arquivo enviado é muito grande.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('deve retornar mensagem amigável para HTTP 429 (Rate Limit)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ message: 'Too Many Requests' }),
    })

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData)
    ).rejects.toThrow('Muitas tentativas em pouco tempo.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('deve retornar mensagem amigável para HTTP 500 e 503 (Erro de servidor)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ message: 'Internal Server Error' }),
    })

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData)
    ).rejects.toThrow('Não foi possível concluir sua inscrição agora.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('deve repassar a mensagem real da API para HTTP 400 ou 422 de validação', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'O CPF informado é inválido.' }),
    })

    const formData = new FormData()

    await expect(
      submitFormDataWithResilience('/talent-pool/register', formData)
    ).rejects.toThrow('O CPF informado é inválido.')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('registerTalentPool deve integrar com a resiliência e repassar Authorization se autenticado', async () => {
    let capturedHeaders = null
    globalThis.fetch = vi.fn().mockImplementation((_url, options) => {
      capturedHeaders = options.headers
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, candidate_id: 42 }),
      })
    })

    globalThis.localStorage.setItem('ael_candidate_token', 'test-token-xyz')

    const formData = new FormData()
    const res = await registerTalentPool(formData)

    expect(res).toEqual({ success: true, candidate_id: 42 })
    expect(capturedHeaders['x-request-id']).toBeDefined()
    expect(capturedHeaders['Authorization']).toBe('Bearer test-token-xyz')

    globalThis.localStorage.removeItem('ael_candidate_token')
  })

  it('submitApplication deve integrar com a resiliência em /apply', async () => {
    let capturedUrl = null
    globalThis.fetch = vi.fn().mockImplementation((url) => {
      capturedUrl = url
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, application_id: 99 }),
      })
    })

    const formData = new FormData()
    const res = await submitApplication(formData)

    expect(res).toEqual({ success: true, application_id: 99 })
    expect(capturedUrl).toContain('/apply')
  })
})
