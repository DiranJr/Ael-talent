/**
 * A&L Talent — Router SPA (hash-based) com suporte a Code Splitting, Lazy Loading & Query Strings
 */

const routes = {}
const moduleCache = new Map()
let currentCleanup = null
let progressBarEl = null
let navigationId = 0
let renderCurrentRoute = null
let routeGuard = null

export function route(path, handlerOrLoader) {
  routes[path] = handlerOrLoader
}

export function navigate(path) {
  // Atribuir o mesmo hash não dispara "hashchange": sem isto, navegar para a
  // rota em que já se está não renderizaria nada.
  if (window.location.hash.slice(1) === path) {
    renderCurrentRoute?.()
    return
  }
  window.location.hash = path
}

/** Renderiza novamente a rota atual (recuperação de erro, troca de sessão) */
export function reloadRoute() {
  return renderCurrentRoute?.()
}

/**
 * Registra a guarda executada antes de carregar qualquer rota. Recebe o path e
 * devolve o path de destino quando a rota não puder ser exibida (ou null).
 */
export function setRouteGuard(guard) {
  routeGuard = guard
}

export function getCurrentPath() {
  const hash = window.location.hash.slice(1) || '/'
  return hash.split('?')[0] || '/'
}

export function getQueryParams() {
  const hash = window.location.hash.slice(1) || ''
  const qsIndex = hash.indexOf('?')
  if (qsIndex === -1) return {}
  const qs = hash.slice(qsIndex + 1)
  const params = {}
  new URLSearchParams(qs).forEach((val, key) => {
    params[key] = val
  })
  return params
}

function matchRoute(fullPath) {
  const [pathname, queryString] = fullPath.split('?')
  const queryParams = {}
  if (queryString) {
    new URLSearchParams(queryString).forEach((val, key) => {
      queryParams[key] = val
    })
  }

  // Exact match no pathname puro
  if (routes[pathname]) {
    return { handlerOrLoader: routes[pathname], params: { ...queryParams } }
  }

  // Param match: /jobs/:id
  for (const pattern of Object.keys(routes)) {
    const patternParts = pattern.split('/')
    const pathParts = pathname.split('/')

    if (patternParts.length !== pathParts.length) continue

    const params = { ...queryParams }
    let matched = true

    for (let i = 0; i < patternParts.length; i++) {
      if (patternParts[i].startsWith(':')) {
        params[patternParts[i].slice(1)] = decodeURIComponent(pathParts[i])
      } else if (patternParts[i] !== pathParts[i]) {
        matched = false
        break
      }
    }

    if (matched) return { handlerOrLoader: routes[pattern], params }
  }

  return null
}

function ensureProgressBar() {
  if (!progressBarEl) {
    progressBarEl = document.createElement('div')
    progressBarEl.className = 'route-progress-bar'
    progressBarEl.setAttribute('aria-hidden', 'true')
    document.body.appendChild(progressBarEl)
  }
}

function showProgressBar() {
  ensureProgressBar()
  progressBarEl.classList.add('is-active')
}

function hideProgressBar() {
  if (progressBarEl) {
    progressBarEl.classList.remove('is-active')
  }
}

async function resolveHandler(handlerOrLoader) {
  const cached = moduleCache.get(handlerOrLoader)
  if (cached) return cached
  if (typeof handlerOrLoader !== 'function') return handlerOrLoader

  // Só exibe barra de progresso se o módulo demorar mais de 150ms
  const timeoutId = setTimeout(showProgressBar, 150)
  try {
    const resolved = await handlerOrLoader()
    const handler = typeof resolved === 'function' ? resolved : resolved.default || resolved
    moduleCache.set(handlerOrLoader, handler)
    return handler
  } finally {
    clearTimeout(timeoutId)
    hideProgressBar()
  }
}

export function initRouter(appEl) {
  async function render() {
    const id = ++navigationId
    const isCurrent = () => id === navigationId
    const rawHash = window.location.hash.slice(1) || '/'

    const redirect = routeGuard?.(rawHash.split('?')[0])
    if (redirect) {
      navigate(redirect)
      return
    }

    if (currentCleanup) {
      currentCleanup()
      currentCleanup = null
    }

    // Cada navegação recebe um container próprio. Uma tela anterior que termine
    // de carregar depois (ex.: requisição pendente no logout) escreve em um
    // elemento já descartado, e não por cima da tela atual.
    const viewEl = document.createElement('div')
    viewEl.className = 'route-view'

    try {
      const matched = matchRoute(rawHash)
      if (!matched) {
        viewEl.innerHTML = notFoundPage()
        mountView(appEl, viewEl)
        return
      }

      const handler = await resolveHandler(matched.handlerOrLoader)
      if (!isCurrent()) return

      viewEl.innerHTML = loadingPage()
      mountView(appEl, viewEl)
      window.scrollTo({ top: 0, behavior: 'instant' })

      const result = await handler(matched.params, viewEl)
      if (typeof result === 'function') {
        if (isCurrent()) currentCleanup = result
        else result()
      }
    } catch (err) {
      // Falha de uma tela que o usuário já deixou não interessa à tela atual
      if (!isCurrent()) return
      console.error('Route error:', err)
      showErrorPage(appEl, viewEl, err)
    }
  }

  renderCurrentRoute = render
  window.addEventListener('hashchange', render)
  render()
}

// Sem replaceChildren: celulares com navegador antigo não têm esse método
function mountView(appEl, viewEl) {
  appEl.innerHTML = ''
  appEl.appendChild(viewEl)
}

function showErrorPage(appEl, viewEl, err) {
  // Módulo da tela não carregou: rede instável ou versão nova publicada com a aba aberta
  const isModuleError = /dynamically imported module|module script|Importing a module/i.test(err?.message || '')
  viewEl.innerHTML = errorPage(
    isModuleError
      ? 'Não foi possível carregar esta tela. Verifique sua conexão e tente novamente. Se o problema continuar, atualize a página para obter a versão mais recente do sistema.'
      : 'Ocorreu um erro inesperado ao exibir esta tela. Tente novamente.',
    isModuleError
  )
  viewEl.querySelector('[data-route-retry]')?.addEventListener('click', () => renderCurrentRoute())
  viewEl.querySelector('[data-route-refresh]')?.addEventListener('click', () => window.location.reload())
  mountView(appEl, viewEl)
}

function loadingPage() {
  return `
    <div class="route-loading" role="status" aria-live="polite">
      <span class="route-loading-spinner" aria-hidden="true"></span>
      <span>Carregando...</span>
    </div>
  `
}

function notFoundPage() {
  return `
    <div class="section">
      <div class="container">
        <div class="empty-state">
          <div class="empty-state-icon">
            ${iconSvg('map-pin-off')}
          </div>
          <h3>Página não encontrada</h3>
          <p>A página que você buscou não existe ou foi removida.</p>
          <a href="#/" class="btn btn-primary">Voltar ao início</a>
        </div>
      </div>
    </div>
  `
}

function errorPage(message, canRefresh) {
  return `
    <div class="section">
      <div class="container">
        <div class="empty-state" role="alert">
          <div class="empty-state-icon">⚠️</div>
          <h3>Erro ao carregar página</h3>
          <p>${escHtml(message)}</p>
          <div style="display: flex; gap: 0.75rem; justify-content: center; flex-wrap: wrap;">
            <button type="button" class="btn btn-primary" data-route-retry>Tentar novamente</button>
            ${canRefresh ? '<button type="button" class="btn btn-outline" data-route-refresh>Atualizar página</button>' : ''}
            <a href="#/" class="btn btn-outline">Voltar ao início</a>
          </div>
        </div>
      </div>
    </div>
  `
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function iconSvg(name) {
  if (name === 'map-pin-off') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12.75 4.5a7.5 7.5 0 0 1 6.75 7.5c0 4.5-6.75 9.75-6.75 9.75S6 16.5 6 12a7.48 7.48 0 0 1 1.5-4.5"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`
  }
  return ''
}
