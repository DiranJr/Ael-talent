/**
 * A&L Talent Admin — Listagem e Gestão de Vagas com Recrutadores
 */

import { adminDeleteJob, adminGetJobs, adminToggleJobStatus, getAdminUser, isSessionInterrupted } from '../../api.js'
import { bindAdminLayoutEvents, renderAdminLayout } from '../../components/AdminLayout.js'
import { openShareJobModal } from '../../components/ShareJobModal.js'
import { showToast } from '../../components/Toast.js'
import { isJobPublished } from '../../utils/jobs.js'

export async function renderAdminJobs(params, appEl) {
  const currentUser = getAdminUser() || {}

  const topActions = `
    <a href="#/admin/jobs/new" class="btn btn-primary btn-sm">
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
      <span>Nova Vaga</span>
    </a>
  `

  // Renderiza Skeleton imediato
  appEl.innerHTML = renderAdminLayout(renderJobsSkeleton(), {
    title: 'Gestão de Vagas',
    activeRoute: '/admin/jobs',
    topActionsHtml: topActions,
  })
  bindAdminLayoutEvents(appEl)

  let jobsData = []
  try {
    const res = await adminGetJobs()
    if (!appEl.isConnected) return
    jobsData = res.jobs || []
  } catch (err) {
    if (isSessionInterrupted(err) || !appEl.isConnected) return
    appEl.innerHTML = renderAdminLayout(renderJobsError(err), {
      title: 'Gestão de Vagas',
      activeRoute: '/admin/jobs',
      topActionsHtml: topActions,
    })
    bindAdminLayoutEvents(appEl)
    appEl.querySelector('#admin-jobs-retry-btn')?.addEventListener('click', () => renderAdminJobs(params, appEl))
    return
  }

  const myJobsCount = jobsData.filter((j) => j.recruiter_id === currentUser.user_id).length

  const content = `
    <!-- FILTROS E BUSCA -->
    <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 1.5rem; flex-wrap: wrap;">
      <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
        <button class="btn btn-sm btn-dark job-filter-btn active" data-status="">Todas (${jobsData.length})</button>
        ${myJobsCount > 0 ? `<button class="btn btn-sm btn-outline job-recruiter-filter-btn" data-recruiter="${escHtml(currentUser.user_id)}">⭐ Minhas Vagas (${myJobsCount})</button>` : ''}
        <button class="btn btn-sm btn-outline job-filter-btn" data-status="active">Publicadas</button>
        <button class="btn btn-sm btn-outline job-filter-btn" data-status="hold">Pausadas</button>
        <button class="btn btn-sm btn-outline job-filter-btn" data-status="closed">Encerradas</button>
      </div>

      <div style="width: 280px;">
        <input id="admin-job-search" type="search" class="form-control" placeholder="Buscar vaga ou recrutador..." style="padding: 0.5rem 0.875rem; font-size: 0.875rem;" />
      </div>
    </div>

    <!-- TABELA DE VAGAS -->
    <div class="data-card">
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th style="min-width: 160px;">Título da Vaga</th>
              <th style="min-width: 105px;">Departamento</th>
              <th style="min-width: 110px;">Recrutador(a)</th>
              <th style="min-width: 90px;">Local</th>
              <th style="min-width: 75px; text-align: center;">Inscritos</th>
              <th style="min-width: 105px; text-align: center;">Status</th>
              <th style="min-width: 210px; padding-left: 0; text-align: right;">Ações</th>
            </tr>
          </thead>
          <tbody id="admin-jobs-tbody">
            ${renderJobsRows(jobsData, currentUser)}
          </tbody>
        </table>
      </div>
    </div>
  `

  appEl.innerHTML = renderAdminLayout(content, {
    title: 'Gestão de Vagas',
    activeRoute: '/admin/jobs',
    topActionsHtml: topActions,
  })

  bindAdminLayoutEvents(appEl)
  bindJobsEvents(appEl, jobsData, currentUser)
}

function renderJobsError(err) {
  return `
    <div class="empty-state" role="alert">
      <div class="empty-state-icon">⚠️</div>
      <h3>Não foi possível carregar as vagas</h3>
      <p>${escHtml(err?.message || 'Tente novamente em alguns instantes.')}</p>
      <button type="button" class="btn btn-primary" id="admin-jobs-retry-btn" style="margin-top: 1.25rem;">Tentar novamente</button>
    </div>
  `
}

function renderJobsSkeleton() {
  return `
    <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 1.5rem;" aria-hidden="true">
      <div style="display: flex; gap: 0.5rem;">
        <div class="skeleton" style="width: 90px; height: 32px; border-radius: 4px;"></div>
        <div class="skeleton" style="width: 90px; height: 32px; border-radius: 4px;"></div>
        <div class="skeleton" style="width: 90px; height: 32px; border-radius: 4px;"></div>
      </div>
      <div class="skeleton" style="width: 240px; height: 36px; border-radius: 6px;"></div>
    </div>

    <div class="data-card" aria-hidden="true">
      <div style="padding: 1rem; display: flex; flex-direction: column; gap: 0.875rem;">
        ${[1, 2, 3, 4, 5, 6]
          .map(
            () => `
          <div style="display: grid; grid-template-columns: 2fr 1fr 1fr 1fr 0.8fr 1fr 1.5fr; gap: 1rem; align-items: center; padding: 0.75rem 0; border-bottom: 1px solid var(--ael-line);">
            <div style="display:flex;flex-direction:column;gap:0.35rem;">
              <div class="skeleton" style="width: 75%; height: 16px;"></div>
              <div class="skeleton" style="width: 45%; height: 12px;"></div>
            </div>
            <div class="skeleton" style="width: 70%; height: 14px;"></div>
            <div class="skeleton" style="width: 65%; height: 14px;"></div>
            <div class="skeleton" style="width: 60%; height: 14px;"></div>
            <div class="skeleton" style="width: 40px; height: 16px; margin: 0 auto;"></div>
            <div class="skeleton skeleton-pill" style="margin: 0 auto;"></div>
            <div style="display:flex;gap:0.35rem;justify-content:flex-end;">
              <div class="skeleton" style="width: 80px; height: 28px; border-radius: 4px;"></div>
              <div class="skeleton" style="width: 60px; height: 28px; border-radius: 4px;"></div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `
}

function renderJobsRows(jobs, currentUser) {
  if (!jobs.length) {
    return `
      <tr>
        <td colspan="7" style="text-align: center; color: var(--ael-muted); padding: 3rem;">
          Nenhuma vaga encontrada com os filtros selecionados.
        </td>
      </tr>
    `
  }

  const isAdmin =
    (currentUser?.access_level || 0) >= 400 || currentUser?.role === 'Administrador' || currentUser?.role === 'admin'

  return jobs
    .map((job) => {
      const isClosed = job.status === 'Closed' || job.status === 'Canceled'
      const isHold = job.status === 'On Hold'
      const isPublic = !isClosed && !isHold && isJobPublished(job)
      const statusLabel = isClosed ? 'Encerrada' : isHold ? 'Pausada' : isPublic ? 'Publicada' : job.status
      const statusPillClass = isPublic ? 'green' : isHold ? 'amber' : 'gray'
      const isMyJob = job.recruiter_id === currentUser?.user_id

      return `
      <tr data-id="${escHtml(job.joborder_id)}">
        <td>
          <div style="font-weight: 700; color: var(--ael-ink); font-size: 0.9375rem; line-height: 1.35;">${escHtml(job.title)}</div>
          <div style="font-size: 0.75rem; color: var(--ael-muted); margin-top: 3px;">${escHtml(job.type || 'CLT')} · Criada em ${formatDate(job.date_created)}</div>
        </td>
        <td>
          <span style="font-weight: 600; font-size: 0.8125rem; color: var(--ael-ink);">${escHtml(job.department_name || 'Geral')}</span>
        </td>
        <td>
          <div style="display: flex; align-items: center; gap: 0.35rem; font-size: 0.8125rem;">
            <span style="color: ${isMyJob ? 'var(--ael-green-base)' : 'var(--ael-ink)'}; font-weight: ${isMyJob ? '700' : '500'};">
              ${escHtml(job.recruiter_name || 'Não atribuído')}
            </span>
            ${isMyJob ? '<span style="font-size:0.625rem;background:rgba(0,230,118,0.15);color:var(--ael-green-base);padding:1px 5px;border-radius:4px;font-weight:700;">Você</span>' : ''}
          </div>
        </td>
        <td>
          <span style="font-size: 0.8125rem;">${escHtml([job.city, job.state].filter(Boolean).join(' - ') || '—')}</span>
        </td>
        <td style="text-align: center;">
          <div style="font-weight: 700; font-size: 0.9375rem; color: var(--ael-green-base);">
            ${Number(job.total_applicants) || 0}
            ${Number(job.new_applicants) > 0 ? `<span style="font-size:0.6875rem;background:var(--ael-green-accent);color:var(--ael-dark-surface);font-weight:800;padding:1px 5px;border-radius:999px;margin-left:4px;">${Number(job.new_applicants)} novos</span>` : ''}
          </div>
        </td>
        <td style="text-align: center;">
          <span class="status-pill ${statusPillClass}">${escHtml(statusLabel)}</span>
        </td>
        <td style="padding-left: 0; text-align: right;">
          <div style="display: inline-flex; gap: 0.35rem; align-items: center; justify-content: flex-end; flex-wrap: wrap;">
            <!-- Botão Ver Candidatos -->
            <a href="#/admin/candidates?joborder_id=${escHtml(job.joborder_id)}" class="admin-action-btn primary" title="Ver candidatos inscritos nesta vaga">
              👥 Candidatos
            </a>

            <!-- Botão Editar -->
            <a href="#/admin/jobs/${escHtml(job.joborder_id)}/edit" class="admin-action-btn job-edit-btn" title="Editar informações da vaga">
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
              <span>Editar</span>
            </a>

            <!-- Botão Compartilhar -->
            <button type="button" class="admin-action-btn btn-share job-share-btn" data-id="${escHtml(job.joborder_id)}" title="Compartilhar vaga e gerar links de candidatura">
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
              <span>Compartilhar</span>
            </button>

            <!-- Ações de Ciclo de Vida -->
            ${
              isClosed
                ? `
              <button type="button" class="admin-action-btn btn-publish job-action-btn" data-action="reopen" data-id="${escHtml(job.joborder_id)}" title="Reabrir e publicar vaga no mural">
                🔄 Reabrir
              </button>
            `
                : `
              ${
                isPublic
                  ? `
                <button type="button" class="admin-action-btn job-action-btn" data-action="pause" data-id="${escHtml(job.joborder_id)}" title="Pausar vaga (ocultar temporariamente do portal)">
                  ⏸ Pausar
                </button>
              `
                  : `
                <button type="button" class="admin-action-btn btn-publish job-action-btn" data-action="publish" data-id="${escHtml(job.joborder_id)}" title="Publicar no portal de carreiras">
                  ▶ Publicar
                </button>
              `
              }

              <button type="button" class="admin-action-btn btn-warning job-action-btn" data-action="close" data-id="${escHtml(job.joborder_id)}" title="Encerrar processo seletivo desta vaga">
                🔒 Encerrar
              </button>
            `
            }

            <!-- Ação Rápida: Excluir -->
            ${
              isAdmin
                ? `
              <button type="button" class="btn-icon btn-danger-icon job-delete-btn" data-id="${escHtml(job.joborder_id)}" data-title="${escHtml(job.title)}" title="Excluir vaga permanentemente">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
              </button>
            `
                : ''
            }
          </div>
        </td>
      </tr>
    `
    })
    .join('')
}

function bindJobsEvents(appEl, jobsData, currentUser) {
  let currentStatus = ''
  let currentRecruiter = ''
  let currentSearch = ''

  function filterAndRender() {
    let filtered = jobsData

    if (currentStatus) {
      if (currentStatus === 'active') filtered = filtered.filter((j) => isJobPublished(j))
      else if (currentStatus === 'hold') filtered = filtered.filter((j) => j.status === 'On Hold')
      else if (currentStatus === 'closed')
        filtered = filtered.filter((j) => j.status === 'Closed' || j.status === 'Canceled')
    }

    if (currentRecruiter) {
      filtered = filtered.filter((j) => String(j.recruiter_id) === String(currentRecruiter))
    }

    if (currentSearch) {
      const q = currentSearch.toLowerCase()
      filtered = filtered.filter(
        (j) =>
          (j.title || '').toLowerCase().includes(q) ||
          (j.city || '').toLowerCase().includes(q) ||
          (j.department_name || '').toLowerCase().includes(q) ||
          (j.recruiter_name || '').toLowerCase().includes(q)
      )
    }

    const tbody = document.getElementById('admin-jobs-tbody')
    if (tbody) tbody.innerHTML = renderJobsRows(filtered, currentUser)
    bindRowActions(appEl, jobsData)
  }

  // Filtros de Status
  appEl.querySelectorAll('.job-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      appEl.querySelectorAll('.job-filter-btn').forEach((b) => {
        b.classList.remove('btn-dark', 'active')
        b.classList.add('btn-outline')
      })
      btn.classList.add('btn-dark', 'active')
      btn.classList.remove('btn-outline')
      currentStatus = btn.dataset.status
      currentRecruiter = ''
      filterAndRender()
    })
  })

  // Filtro Minhas Vagas
  appEl.querySelector('.job-recruiter-filter-btn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget
    const isAlreadyActive = btn.classList.contains('btn-dark')

    appEl.querySelectorAll('.job-filter-btn, .job-recruiter-filter-btn').forEach((b) => {
      b.classList.remove('btn-dark', 'active')
      b.classList.add('btn-outline')
    })

    if (!isAlreadyActive) {
      btn.classList.add('btn-dark', 'active')
      btn.classList.remove('btn-outline')
      currentRecruiter = btn.dataset.recruiter
      currentStatus = ''
    } else {
      currentRecruiter = ''
    }
    filterAndRender()
  })

  // Busca
  const searchInput = document.getElementById('admin-job-search')
  searchInput?.addEventListener('input', (e) => {
    currentSearch = e.target.value.trim()
    filterAndRender()
  })

  bindRowActions(appEl, jobsData)
}

function bindRowActions(appEl, jobsData = []) {
  // Ação de Compartilhar Vaga (Modal com Links, Redes Sociais e QR Code)
  appEl.querySelectorAll('.job-share-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id
      const job = jobsData.find((j) => String(j.joborder_id) === String(id))
      if (job) {
        openShareJobModal(job)
      }
    })
  })

  // Ações de Toggle Status (Publicar / Pausar / Encerrar / Reabrir)
  appEl.querySelectorAll('.job-action-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return
      const id = btn.dataset.id
      const action = btn.dataset.action
      btn.disabled = true
      btn.style.opacity = '0.6'

      let msg = 'Status da vaga atualizado.'
      if (action === 'publish' || action === 'reopen') msg = 'Vaga publicada e visível no portal.'
      else if (action === 'pause') msg = 'Vaga pausada e ocultada temporariamente do mural.'
      else if (action === 'close') msg = 'Vaga encerrada com sucesso.'

      try {
        await adminToggleJobStatus(id, action)
        showToast({
          title: 'Status atualizado!',
          message: msg,
          type: 'success',
        })
        if (appEl.isConnected) renderAdminJobs({}, appEl)
      } catch (err) {
        if (isSessionInterrupted(err)) return
        showToast({ title: 'Erro', message: err.message, type: 'error' })
        btn.disabled = false
        btn.style.opacity = '1'
      }
    })
  })

  // Ação de Exclusão
  appEl.querySelectorAll('.job-delete-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return
      const id = btn.dataset.id
      const title = btn.dataset.title
      if (
        confirm(`Tem certeza que deseja excluir a vaga "${title}"? Todas as candidaturas vinculadas serão removidas.`)
      ) {
        btn.disabled = true
        btn.style.opacity = '0.6'
        try {
          await adminDeleteJob(id)
          showToast({ title: 'Vaga excluída', message: 'A vaga foi removida do sistema.', type: 'success' })
          if (appEl.isConnected) renderAdminJobs({}, appEl)
        } catch (err) {
          if (isSessionInterrupted(err)) return
          showToast({ title: 'Erro ao excluir', message: err.message, type: 'error' })
          btn.disabled = false
          btn.style.opacity = '1'
        }
      }
    })
  })
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function formatDate(d) {
  if (!d) return '—'
  try {
    return new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
  } catch {
    return String(d)
  }
}
