/**
 * A&L Talent — Entry Point com Route-Level Code Splitting
 */

import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/admin.css'

import { hasValidAdminSession, setAdminSessionExpiredHandler } from './api.js'
import { renderFooter } from './components/Footer.js'
import { renderHeader } from './components/Header.js'
import { showToast } from './components/Toast.js'
import { getCurrentPath, initRouter, navigate, reloadRoute, route, setRouteGuard } from './router.js'

const appEl = document.getElementById('app')
const mainEl = document.createElement('main')
mainEl.id = 'main-content'
mainEl.setAttribute('role', 'main')

// ─── Layout Shell Público ───────────────────────────────────────
const { el: headerEl } = renderHeader()
const footerEl = renderFooter()

appEl.appendChild(headerEl)
appEl.appendChild(mainEl)
appEl.appendChild(footerEl)

// Controla visibilidade de Header/Footer públicos nas rotas de admin
function updateLayoutVisibility() {
  const hash = window.location.hash.slice(1) || '/'
  const isAdmin = hash.startsWith('/admin')
  headerEl.style.display = isAdmin ? 'none' : ''
  footerEl.style.display = isAdmin ? 'none' : ''
}
window.addEventListener('hashchange', updateLayoutVisibility)
updateLayoutVisibility()

// ─── Rotas Públicas (Dynamic Imports / Code Splitting) ────────────
route('/', () => import('./pages/Home.js').then((m) => m.renderHome))
route('/jobs', () => import('./pages/Home.js').then((m) => m.renderHome))
route('/jobs/:id', () => import('./pages/JobDetail.js').then((m) => m.renderJobDetail))
route('/jobs/:id/apply', () => import('./pages/TalentPoolRegister.js').then((m) => m.renderTalentPoolRegister))
route('/talent-pool', () => import('./pages/TalentPoolRegister.js').then((m) => m.renderTalentPoolRegister))
route('/talent-pool/register', () => import('./pages/TalentPoolRegister.js').then((m) => m.renderTalentPoolRegister))
route('/banco-talentos', () => import('./pages/TalentPoolRegister.js').then((m) => m.renderTalentPoolRegister))
route('/candidato', () => import('./pages/CandidatePortal.js').then((m) => m.renderCandidatePortal))
route('/meu-perfil', () => import('./pages/CandidatePortal.js').then((m) => m.renderCandidatePortal))
route('/recuperar-senha', () => import('./pages/CandidatePortal.js').then((m) => m.renderCandidatePortal))
route('/reset-password', () => import('./pages/CandidatePortal.js').then((m) => m.renderCandidatePortal))
route('/esqueci-senha', () => import('./pages/CandidatePortal.js').then((m) => m.renderCandidatePortal))
route('/privacidade', () => import('./pages/PrivacyPolicy.js').then((m) => m.renderPrivacyPolicy))

// ─── Rotas Administrativas RH (Carregadas exclusivamente sob demanda) ─
route('/admin/login', () => import('./pages/admin/AdminLogin.js').then((m) => m.renderAdminLogin))
route('/admin', () => import('./pages/admin/AdminDashboard.js').then((m) => m.renderAdminDashboard))
route('/admin/jobs', () => import('./pages/admin/AdminJobs.js').then((m) => m.renderAdminJobs))
route('/admin/jobs/new', () => import('./pages/admin/AdminJobForm.js').then((m) => m.renderAdminJobForm))
route('/admin/jobs/:id/edit', () => import('./pages/admin/AdminJobForm.js').then((m) => m.renderAdminJobForm))
route('/admin/candidates', () => import('./pages/admin/AdminCandidates.js').then((m) => m.renderAdminCandidates))
route('/admin/talent-pool', () => import('./pages/admin/AdminTalentPool.js').then((m) => m.renderAdminTalentPool))
route('/admin/departments', () => import('./pages/admin/AdminDepartments.js').then((m) => m.renderAdminDepartments))
route('/admin/users', () => import('./pages/admin/AdminUsers.js').then((m) => m.renderAdminUsers))

// ─── Sessão do RH ──────────────────────────────────────────────
const isAdminPath = (path) => path === '/admin' || path.startsWith('/admin/')

// Nenhuma tela do painel é montada sem token e perfil carregados. Sessão vencida é
// recusada pelo servidor e tratada em setAdminSessionExpiredHandler. A guarda não
// apaga nada na tela de login: o armazenamento é compartilhado entre as abas.
setRouteGuard((path) => {
  if (!isAdminPath(path)) return null
  const isValid = hasValidAdminSession()
  if (path === '/admin/login') {
    return isValid ? '/admin' : null
  }
  return isValid ? null : '/admin/login'
})

setAdminSessionExpiredHandler(() => {
  if (!isAdminPath(getCurrentPath())) return
  showToast({
    title: 'Sessão encerrada',
    message: 'Sua sessão expirou. Entre novamente para continuar.',
    type: 'error',
  })
  navigate('/admin/login')
})

// ─── Sessão do candidato ───────────────────────────────────────
// Telas do portal que exibem ou enviam dados do candidato conectado
const isCandidateFormPath = (path) =>
  path === '/talent-pool' ||
  path.startsWith('/talent-pool/') ||
  path === '/banco-talentos' ||
  /^\/jobs\/[^/]+\/apply$/.test(path)
const isCandidateDataPath = (path) =>
  path === '/candidato' || path === '/meu-perfil' || /^\/jobs\/[^/]+$/.test(path) || isCandidateFormPath(path)

// Login/logout feito em outra aba: esta aba acompanha a sessão atual do navegador
window.addEventListener('storage', (e) => {
  if (e.storageArea && e.storageArea !== localStorage) return
  const path = getCurrentPath()
  const isCleared = e.key === null // localStorage.clear()

  if ((e.key === 'ael_admin_token' || isCleared) && isAdminPath(path)) {
    reloadRoute()
    return
  }

  if (e.key === 'ael_candidate_token' || e.key === 'ael_candidate_user' || isCleared) {
    // Cabeçalho público mostra o nome do candidato conectado
    window.dispatchEvent(new Event('ael:candidate-session'))
    if (e.key === 'ael_candidate_user' || !isCandidateDataPath(path)) return
    // Formulário em preenchimento sem login: entrar em outra aba não apaga o que foi digitado
    if (!isCleared && !e.oldValue && isCandidateFormPath(path)) return
    reloadRoute()
  }
})

// ─── Inicia o router ───────────────────────────────────────────
initRouter(mainEl)

// ─── Scroll to top on route change (exceto se for para a seção de vagas) ─────────────────────────────
window.addEventListener('hashchange', () => {
  const hash = window.location.hash.slice(1) || '/'
  if (hash !== '/jobs' && !hash.includes('vagas')) {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
})
