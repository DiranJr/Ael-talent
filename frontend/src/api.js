/**
 * A&L Talent — API Client
 * Consome o servidor Node.js em /api/*
 */

const API_BASE = '/api'

export function getAdminToken() {
  return localStorage.getItem('ael_admin_token')
}

export function getAdminUser() {
  try {
    return JSON.parse(localStorage.getItem('ael_admin_user') || 'null')
  } catch {
    return null
  }
}

// Cada sessão do RH tem seu próprio AbortController: ao encerrar ou trocar de
// sessão, as requisições ainda pendentes da sessão anterior são canceladas e
// suas respostas nunca chegam às telas da sessão seguinte.
let adminSessionController = new AbortController()

function resetAdminSessionRequests() {
  adminSessionController.abort()
  adminSessionController = new AbortController()
}

export function setAdminAuth(token, user) {
  resetAdminSessionRequests()
  // O token é gravado por último: é ele que avisa as outras abas, que já
  // precisam encontrar o perfil completo ao reagir ao novo login.
  localStorage.setItem('ael_admin_user', JSON.stringify(user))
  localStorage.setItem('ael_admin_token', token)
}

export function clearAdminAuth() {
  resetAdminSessionRequests()
  localStorage.removeItem('ael_admin_token')
  localStorage.removeItem('ael_admin_user')
}

/**
 * Indica se há uma sessão do RH neste navegador: token E perfil/permissões
 * carregados. É apenas uma checagem de navegação — a autorização e a validade do
 * token são decididas pelo servidor (401), pois o relógio do computador do
 * usuário pode estar errado e recusaria um login recém-feito.
 */
export function hasValidAdminSession() {
  return Boolean(getAdminToken() && getAdminUser()?.user_id)
}

/** Erro HTTP da API, com o status original preservado para tratamento pelas telas */
export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/**
 * true quando a requisição falhou porque a sessão terminou (401) ou foi
 * encerrada/trocada com a requisição em andamento. O redirecionamento já é
 * feito pela camada de sessão: a tela só precisa parar de renderizar.
 */
export function isSessionInterrupted(err) {
  return err?.status === 401 || err?.name === 'AbortError'
}

let onAdminSessionExpired = null

/** Registra o que fazer quando o servidor recusa a sessão atual do RH */
export function setAdminSessionExpiredHandler(handler) {
  onAdminSessionExpired = handler
}

// Só encerra a sessão se o token recusado ainda for o atual: um 401 atrasado da
// sessão anterior não pode derrubar o login que acabou de ser feito.
function handleAdminUnauthorized(rejectedToken) {
  if (!rejectedToken || rejectedToken !== getAdminToken()) return
  clearAdminAuth()
  onAdminSessionExpired?.()
}

async function apiFetch(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  }

  const isAdminRequest =
    path !== '/admin/login' && (path.startsWith('/admin') || path.startsWith('/talent-pool/candidates'))
  let adminTokenUsed = null

  // Se nenhum header de Autorização foi explicitamente passado:
  if (!headers['Authorization']) {
    const adminToken = getAdminToken()
    if (adminToken && isAdminRequest) {
      adminTokenUsed = adminToken
      headers['Authorization'] = `Bearer ${adminToken}`
    } else {
      const candToken = getCandidateToken()
      if (candToken && (path.startsWith('/talent-pool/me') || path.startsWith('/talent-pool/photo'))) {
        headers['Authorization'] = `Bearer ${candToken}`
      }
    }
  }

  let res
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...(adminTokenUsed ? { signal: adminSessionController.signal } : {}),
      ...options,
      headers,
    })
  } catch (err) {
    if (err.name === 'AbortError') {
      const aborted = new ApiError('A sessão foi encerrada antes da conclusão desta operação.', 0)
      aborted.name = 'AbortError'
      throw aborted
    }
    // A mensagem de falha de rede varia por navegador ("Failed to fetch", "Load failed"...)
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.', 0)
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    if (res.status === 401 && adminTokenUsed) handleAdminUnauthorized(adminTokenUsed)
    throw new ApiError(err.message || err.error || `Erro ${res.status} ao se comunicar com o servidor.`, res.status)
  }

  return res.json()
}

// ─── Rotas Públicas ─────────────────────────────────────────────

/** Lista vagas publicadas com filtros opcionais */
export async function getJobs({ search = '', department = '', location = '' } = {}) {
  const params = new URLSearchParams()
  if (search) params.set('q', search)
  if (department) params.set('department', department)
  if (location) params.set('location', location)

  const qs = params.toString() ? `?${params}` : ''
  return apiFetch(`/jobs${qs}`)
}

/** Detalhe de uma vaga */
export async function getJob(id) {
  return apiFetch(`/jobs/${id}`)
}

/** Retorna filtros dinâmicos de departamentos e localidades do OpenCATS */
export async function getFilters() {
  return apiFetch('/filters')
}

/**
 * Utilitário seguro para gerar Request ID único (UUID v4)
 */
export function generateRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/**
 * Envia FormData com resiliência para redes móveis instáveis:
 * - Request ID único por tentativa no header 'x-request-id'
 * - AbortController com timeout controlado (padrão 75s)
 * - Diferenciação precisa de erros de rede (offline, oscilação, timeout)
 * - Mensagens específicas para HTTP 413, 429, 500+ e validação 400/422
 * - Sem retry automático
 * - Log seguro no console em modo desenvolvimento (apenas requestId, sem dados sensíveis)
 */
export async function submitFormDataWithResilience(endpoint, formData, options = {}) {
  const { timeoutMs = 75000, extraHeaders = {} } = options

  const requestId = generateRequestId()

  // Registrar tentativa no console apenas em modo desenvolvimento e de forma estritamente segura
  const isDev = Boolean(
    (typeof import.meta !== 'undefined' && import.meta.env?.DEV) ||
      (typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname))
  )
  if (isDev) {
    console.debug('registration_request_id', requestId)
  }

  const headers = {
    'x-request-id': requestId,
    ...extraHeaders,
  }
  // ATENÇÃO: Nunca definir Content-Type para FormData (o navegador calcula os limites multipart)

  const controller = new AbortController()
  let isTimedOut = false

  const timer = setTimeout(() => {
    isTimedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const url = endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      signal: controller.signal,
    })

    if (!res.ok) {
      if (res.status === 413) {
        throw new Error(
          'O arquivo enviado é muito grande.\n\nReduza o tamanho do currículo ou da foto e tente novamente.'
        )
      }

      if (res.status === 429) {
        throw new Error('Muitas tentativas em pouco tempo.\n\nAguarde alguns instantes e tente novamente.')
      }

      if (res.status >= 500) {
        throw new Error(
          'Não foi possível concluir sua inscrição agora.\n\nSeus dados continuam preenchidos.\nTente novamente em alguns instantes.'
        )
      }

      // HTTP 400, 422: Erros de validação
      const errorData = await res.json().catch(() => ({}))
      const apiMessage =
        errorData.error || errorData.message || (Array.isArray(errorData.errors) ? errorData.errors.join(', ') : '')
      if (apiMessage) {
        throw new ApiError(apiMessage, res.status)
      }

      throw new ApiError(`Erro ${res.status} ao processar envio.`, res.status)
    }

    return await res.json()
  } catch (err) {
    // 1. Timeout controlado (AbortController)
    if (isTimedOut || err.name === 'AbortError') {
      throw new Error(
        'O envio demorou mais que o esperado.\n\nSua conexão pode estar instável.\nSeus dados continuam preenchidos.\nTente novamente.'
      )
    }

    // 2. Erros já tratados com mensagem customizada acima
    if (
      err.message &&
      (err.message.includes('O arquivo enviado é muito grande') ||
        err.message.includes('Muitas tentativas em pouco tempo') ||
        err.message.includes('Não foi possível concluir sua inscrição') ||
        err.message.includes('O envio demorou mais que o esperado'))
    ) {
      throw err
    }

    // 3. Verificação de conexão do navegador
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false
    if (isOffline) {
      throw new Error(
        'Você está sem conexão com a internet.\n\nSeus dados continuam preenchidos.\nVerifique sua internet e tente novamente.'
      )
    }

    // 4. Se navigator.onLine === true ou indefinido, mas fetch falhou (conexão caiu/oscilou)
    if (
      err.name === 'TypeError' ||
      (err.message &&
        (err.message.includes('fetch') ||
          err.message.includes('network') ||
          err.message.includes('NetworkError') ||
          err.message.includes('Failed to fetch') ||
          err.message.includes('Load failed')))
    ) {
      throw new Error(
        'Sua conexão oscilou durante o envio.\n\nSeus dados continuam preenchidos.\nVerifique sua internet e tente novamente.'
      )
    }

    // Qualquer outro erro com mensagem real
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** Submete candidatura com arquivo */
export async function submitApplication(formData) {
  return submitFormDataWithResilience('/apply', formData, {
    timeoutMs: 75000,
  })
}

// ─── Rotas Administrativas (RH) ─────────────────────────────────

/** Login do RH */
export async function adminLogin(username, password) {
  const data = await apiFetch('/admin/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  if (data.token && data.user) {
    setAdminAuth(data.token, data.user)
  }
  return data
}

/**
 * Encerra a sessão do RH: limpa o estado local imediatamente e pede ao servidor
 * que revogue o token. Sem rede, a sessão local termina do mesmo jeito.
 */
export function adminLogout() {
  const token = getAdminToken()
  clearAdminAuth()
  if (!token) return
  fetch(`${API_BASE}/admin/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    keepalive: true,
  }).catch(() => {})
}

/** Métricas do Dashboard */
export async function adminGetStats() {
  return apiFetch('/admin/stats')
}

/** Lista de vagas para o painel */
export async function adminGetJobs({ status = '', search = '' } = {}) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (search) params.set('search', search)
  const qs = params.toString() ? `?${params}` : ''
  return apiFetch(`/admin/jobs${qs}`)
}

/** Detalhe completo de uma vaga para edição no painel (qualquer status) */
export async function adminGetJob(id) {
  return apiFetch(`/admin/jobs/${id}`)
}

/** Criar nova vaga */
export async function adminCreateJob(data) {
  return apiFetch('/admin/jobs', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

/** Atualizar vaga existente */
export async function adminUpdateJob(id, data) {
  return apiFetch(`/admin/jobs/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

/** Alternar status rápido da vaga */
export async function adminToggleJobStatus(id, action) {
  return apiFetch(`/admin/jobs/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ action }),
  })
}

/** Excluir vaga */
export async function adminDeleteJob(id) {
  return apiFetch(`/admin/jobs/${id}`, { method: 'DELETE' })
}

/** Lista de candidatos do painel */
export async function adminGetCandidates({ joborder_id = '', status = '', search = '' } = {}) {
  const params = new URLSearchParams()
  if (joborder_id) params.set('joborder_id', joborder_id)
  if (status) params.set('status', status)
  if (search) params.set('search', search)
  const qs = params.toString() ? `?${params}` : ''
  return apiFetch(`/admin/candidates${qs}`)
}

/**
 * Solicita um token de download temporário (3 min, uso único) para um anexo
 * e devolve a URL final pronta para abrir. Substitui o antigo padrão de
 * embutir o token de sessão diretamente na URL (Fase 03 — tokens de download).
 */
async function requestAttachmentDownloadUrl(id, { asAdmin }) {
  const token = asAdmin ? getAdminToken() : getCandidateToken()
  if (!token) throw new Error('Sessão expirada. Faça login novamente.')

  const mintPath = asAdmin ? `/admin/attachments/${id}/download-token` : `/attachments/${id}/download-token`
  const res = await fetch(`${API_BASE}${mintPath}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401 && asAdmin) handleAdminUnauthorized(token)
    throw new Error(data.message || 'Não foi possível gerar o link de download.')
  }

  const downloadPath = asAdmin ? `/admin/attachments/${id}/download` : `/attachments/${id}/download`
  return `${API_BASE}${downloadPath}?dl=${encodeURIComponent(data.download_token)}`
}

/**
 * Abre o anexo em nova aba. O Safari (iPhone/iPad/Mac) bloqueia window.open chamado depois de
 * um await, e o link de download só existe depois do pedido do token. Por isso a aba é aberta
 * ainda no clique e só recebe o endereço quando o link fica pronto.
 * Se o navegador bloquear a nova aba, o arquivo abre na própria aba.
 */
async function openAttachmentInNewTab(id, asAdmin) {
  const tab = window.open('', '_blank')
  try {
    const url = await requestAttachmentDownloadUrl(id, { asAdmin })
    if (tab && !tab.closed) {
      tab.opener = null
      tab.location.href = url
    } else {
      window.location.assign(url)
    }
  } catch (err) {
    if (tab && !tab.closed) tab.close()
    throw err
  }
}

/** Abre o currículo/anexo de um candidato em nova aba (painel do RH) */
export async function openAdminAttachment(id) {
  return openAttachmentInNewTab(id, true)
}

/** Abre o próprio currículo em nova aba (portal do candidato) */
export async function openCandidateAttachment(id) {
  return openAttachmentInNewTab(id, false)
}

/** Alterar status do candidato no processo seletivo */
export async function adminUpdateCandidateStatus(candidateId, jobId, { status, note }) {
  return apiFetch(`/admin/candidates/${candidateId}/jobs/${jobId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, note }),
  })
}

/** Departamentos */
export async function adminGetDepartments() {
  return apiFetch('/admin/departments')
}

export async function adminCreateDepartment(name) {
  return apiFetch('/admin/departments', {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
}

export async function adminDeleteDepartment(id) {
  return apiFetch(`/admin/departments/${id}`, { method: 'DELETE' })
}

// ─── Gestão de Usuários e Recrutadores (RH) ────────────────────

export async function adminGetUsers() {
  return apiFetch('/admin/users')
}

export async function adminCreateUser(userData) {
  return apiFetch('/admin/users', {
    method: 'POST',
    body: JSON.stringify(userData),
  })
}

export async function adminUpdateUser(id, userData) {
  return apiFetch(`/admin/users/${id}`, {
    method: 'PUT',
    body: JSON.stringify(userData),
  })
}

export async function adminDeleteUser(id) {
  return apiFetch(`/admin/users/${id}`, { method: 'DELETE' })
}

/** Ativa ou desativa um usuário sem excluí-lo (soft-delete) */
export async function adminSetUserStatus(id, isActive) {
  return apiFetch(`/admin/users/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: isActive }),
  })
}

// ─── Banco de Talentos ─────────────────────────────────────────

/** Cadastro público no Banco de Talentos (com upload opcional) */
export async function registerTalentPool(formData) {
  const extraHeaders = {}
  const candToken = getCandidateToken()
  if (candToken) {
    extraHeaders['Authorization'] = `Bearer ${candToken}`
  }

  try {
    return await submitFormDataWithResilience('/talent-pool/register', formData, {
      extraHeaders,
      timeoutMs: 75000,
    })
  } catch (err) {
    // Sessão expirada ou revogada: encerra a sessão local para o candidato entrar de novo
    if (err.status === 401 && candToken) clearCandidateAuth()
    throw err
  }
}

/** Listagem de candidatos do Banco de Talentos com filtros estruturados */
export async function adminGetTalentPool(filters = {}) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(filters)) {
    if (v) params.set(k, v)
  }
  const qs = params.toString() ? `?${params}` : ''
  return apiFetch(`/talent-pool/candidates${qs}`)
}

/** Detalhes de um candidato do Banco de Talentos */
export async function adminGetTalentPoolCandidateDetail(id) {
  return apiFetch(`/talent-pool/candidates/${id}`)
}

/** Vincular candidato do Banco de Talentos a uma vaga */
export async function adminAssignCandidateToJob(candidateId, jobId, status = 100) {
  return apiFetch(`/talent-pool/candidates/${candidateId}/assign-job`, {
    method: 'POST',
    body: JSON.stringify({ joborder_id: jobId, status }),
  })
}

/** Lookup de perfil de candidato por e-mail */
export async function lookupCandidate(email) {
  return apiFetch(`/talent-pool/lookup?email=${encodeURIComponent(email)}`)
}

// ─── Autenticação e Sessão do Candidato ─────────────────────────

export function getCandidateToken() {
  return localStorage.getItem('ael_candidate_token')
}

export function getCandidateUser() {
  try {
    return JSON.parse(localStorage.getItem('ael_candidate_user') || 'null')
  } catch {
    return null
  }
}

// Avisa o cabeçalho público, que exibe o nome do candidato conectado
function notifyCandidateSessionChange() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ael:candidate-session'))
}

export function setCandidateAuth(token, user) {
  localStorage.setItem('ael_candidate_token', token)
  if (user) {
    localStorage.setItem('ael_candidate_user', JSON.stringify(user))
  }
  notifyCandidateSessionChange()
}

export function clearCandidateAuth() {
  localStorage.removeItem('ael_candidate_token')
  localStorage.removeItem('ael_candidate_user')
  notifyCandidateSessionChange()
}

/** Login do candidato com e-mail e senha */
export async function candidateLogin(email, password) {
  const data = await apiFetch('/talent-pool/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  if (data.token && data.candidate) {
    setCandidateAuth(data.token, data.candidate)
  }
  return data
}

/** Definir / cadastrar senha do candidato */
export async function candidateSetPassword(email, password) {
  const data = await apiFetch('/talent-pool/set-password', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  if (data.token && data.candidate) {
    setCandidateAuth(data.token, data.candidate)
  }
  return data
}

/** Obter perfil do candidato autenticado */
export async function candidateGetMe() {
  const token = getCandidateToken()
  if (!token) return null
  return apiFetch('/talent-pool/me', {
    headers: { Authorization: `Bearer ${token}` },
  })
}

/** Solicitar recuperação de senha */
export async function candidateForgotPassword(email) {
  return apiFetch('/talent-pool/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  })
}

/** Redefinir senha com token de recuperação */
export async function candidateResetPassword(token, password) {
  return apiFetch('/talent-pool/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  })
}

/** Solicita a exclusão da conta e dos dados pessoais (LGPD) — análise manual pelo RH */
export async function candidateRequestDeletion() {
  const token = getCandidateToken()
  return apiFetch('/talent-pool/request-deletion', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
}

/**
 * Envia um único arquivo da Área do Candidato (foto ou currículo).
 * Trata respostas sem JSON (ex.: 413 do Nginx), limite de tentativas e sessão expirada.
 */
async function uploadCandidateFile(path, field, file, fallbackMessage) {
  const token = getCandidateToken()
  const formData = new FormData()
  formData.append(field, file)
  let res
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
  } catch {
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.', 0)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401) clearCandidateAuth()
    if (res.status === 413) {
      throw new ApiError('O arquivo enviado é muito grande. O limite é de 5MB.', 413)
    }
    if (res.status === 429) {
      throw new ApiError('Muitas tentativas em pouco tempo. Aguarde alguns instantes e tente novamente.', 429)
    }
    throw new ApiError(data.message || data.error || fallbackMessage, res.status)
  }
  return data
}

/** Upload de foto de perfil do candidato */
export async function uploadCandidatePhoto(file) {
  return uploadCandidateFile('/talent-pool/photo', 'photo', file, 'Erro ao enviar foto de perfil.')
}

/** Upload/atualização do currículo do candidato */
export async function uploadCandidateResume(file) {
  return uploadCandidateFile('/talent-pool/resume', 'resume', file, 'Erro ao enviar currículo.')
}

/** Primeiro acesso: solicita o código de 6 dígitos para criar a senha */
export async function candidateFirstAccess(email) {
  return apiFetch('/talent-pool/first-access', {
    method: 'POST',
    body: JSON.stringify({ email }),
  })
}
