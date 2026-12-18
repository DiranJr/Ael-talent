/**
 * A&L Talent Admin — Gestão de Candidatos e Triagem
 */

import {
  adminGetCandidates,
  adminGetJobs,
  adminUpdateCandidateStatus,
  getAdminUser,
  isSessionInterrupted,
  openAdminAttachment,
} from '../../api.js'
import { bindAdminLayoutEvents, renderAdminLayout, renderAdminLoadError } from '../../components/AdminLayout.js'
import { bindCandidateDetailModalEvents, renderCandidateDetailModal } from '../../components/CandidateDetailModal.js'
import { showToast } from '../../components/Toast.js'

const STATUS_OPTIONS = [
  { value: '', label: 'Todos os Status' },
  { value: '100', label: 'Novo / Recebido' },
  { value: '200', label: 'Contactado' },
  { value: '300', label: 'Em Triagem' },
  { value: '500', label: 'Entrevista' },
  { value: '600', label: 'Aprovado / Proposta' },
  { value: '650', label: 'Banco de Talentos' },
  { value: '700', label: 'Não Selecionado' },
]

export async function renderAdminCandidates(params, appEl) {
  const currentUser = getAdminUser() || {}
  const urlParams = new URLSearchParams(window.location.hash.split('?')[1] || '')
  const selectedJobId = params?.joborder_id || urlParams.get('joborder_id') || ''

  // Renderiza Skeleton imediato
  appEl.innerHTML = renderAdminLayout(renderCandidatesSkeleton(), {
    title: 'Triagem de Candidatos',
    activeRoute: '/admin/candidates',
  })
  bindAdminLayoutEvents(appEl)

  let candidates = []
  let jobs = []

  try {
    const [candRes, jobsRes] = await Promise.all([adminGetCandidates({ joborder_id: selectedJobId }), adminGetJobs()])
    candidates = candRes.candidates || []
    jobs = jobsRes.jobs || []
  } catch (err) {
    if (!appEl.isConnected || isSessionInterrupted(err)) return
    renderAdminLoadError(appEl, err, {
      title: 'Triagem de Candidatos',
      activeRoute: '/admin/candidates',
      onRetry: () => renderAdminCandidates(params, appEl),
    })
    return
  }
  if (!appEl.isConnected) return

  const content = `
    <!-- BARRA DE FILTROS -->
    <div class="data-card" style="margin-bottom: 1.5rem; padding: 1.25rem;">
      <div style="display: flex; gap: 1rem; align-items: center; flex-wrap: wrap;">
        <!-- Busca -->
        <div style="flex: 1; min-width: 220px;">
          <input
            id="cand-filter-search"
            type="search"
            class="form-control"
            placeholder="Buscar por nome, e-mail, vaga ou recrutador..."
          />
        </div>

        <!-- Filtro por Vaga -->
        <div style="width: 260px;">
          <select id="cand-filter-job" class="form-control">
            <option value="">Todas as Vagas (${jobs.length})</option>
            ${jobs
              .map(
                (j) => `
              <option value="${escAttr(j.joborder_id)}" ${String(j.joborder_id) === selectedJobId ? 'selected' : ''}>
                ${escHtml(j.title)} (${Number(j.total_applicants) || 0})
              </option>
            `
              )
              .join('')}
          </select>
        </div>

        <!-- Filtro por Status -->
        <div style="width: 200px;">
          <select id="cand-filter-status" class="form-control">
            ${STATUS_OPTIONS.map((s) => `<option value="${s.value}">${s.label}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>

    <!-- TABELA DE CANDIDATOS -->
    <div class="data-card">
      <div class="data-card-header">
        <div class="data-card-title">
          Candidatos Inscritos <span id="cand-total-count" style="font-size: 0.8125rem; font-weight: 400; color: var(--ael-muted);">(${candidates.length} encontrados)</span>
        </div>
      </div>

      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Candidato</th>
              <th>Contato</th>
              <th>Vaga & Recrutador(a)</th>
              <th>Data de Envio</th>
              <th>Etapa do Processo</th>
              <th style="text-align: right; min-width: 125px;">Ações</th>
            </tr>
          </thead>
          <tbody id="admin-candidates-tbody">
            ${renderCandidatesRows(candidates, currentUser)}
          </tbody>
        </table>
      </div>
    </div>

    ${renderCandidateDetailModal()}
  `

  appEl.innerHTML = renderAdminLayout(content, {
    title: 'Triagem de Candidatos',
    activeRoute: '/admin/candidates',
  })

  bindAdminLayoutEvents(appEl)
  bindCandidateDetailModalEvents(appEl)
  bindCandidatesEvents(appEl, candidates, currentUser)
}

function renderCandidatesSkeleton() {
  return `
    <div class="data-card" style="margin-bottom: 1.5rem; padding: 1.25rem;" aria-hidden="true">
      <div style="display: flex; gap: 1rem; align-items: center;">
        <div class="skeleton" style="flex: 1; height: 38px; border-radius: 6px;"></div>
        <div class="skeleton" style="width: 240px; height: 38px; border-radius: 6px;"></div>
        <div class="skeleton" style="width: 180px; height: 38px; border-radius: 6px;"></div>
      </div>
    </div>

    <div class="data-card" aria-hidden="true">
      <div class="data-card-header">
        <div class="skeleton" style="width: 180px; height: 18px;"></div>
      </div>
      <div style="padding: 1rem; display: flex; flex-direction: column; gap: 0.875rem;">
        ${[1, 2, 3, 4, 5, 6]
          .map(
            () => `
          <div style="display: grid; grid-template-columns: 2fr 1.5fr 1.5fr 1fr 1.2fr 1fr; gap: 1rem; align-items: center; padding: 0.75rem 0; border-bottom: 1px solid var(--ael-line);">
            <div style="display:flex;flex-direction:column;gap:0.35rem;">
              <div class="skeleton" style="width: 70%; height: 16px;"></div>
              <div class="skeleton" style="width: 40%; height: 12px;"></div>
            </div>
            <div style="display:flex;flex-direction:column;gap:0.35rem;">
              <div class="skeleton" style="width: 80%; height: 14px;"></div>
              <div class="skeleton" style="width: 50%; height: 12px;"></div>
            </div>
            <div class="skeleton" style="width: 75%; height: 14px;"></div>
            <div class="skeleton" style="width: 60%; height: 14px;"></div>
            <div class="skeleton" style="width: 90%; height: 30px; border-radius: 4px;"></div>
            <div style="display:flex;justify-content:flex-end;">
              <div class="skeleton" style="width: 80px; height: 28px; border-radius: 4px;"></div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `
}

function renderCandidatesRows(candidates, currentUser) {
  if (!candidates.length) {
    return `
      <tr>
        <td colspan="6" style="text-align: center; color: var(--ael-muted); padding: 3rem;">
          Nenhum candidato encontrado com os filtros selecionados.
        </td>
      </tr>
    `
  }

  return candidates
    .map((c) => {
      const isMyJob = c.recruiter_id === currentUser?.user_id
      return `
      <tr data-id="${escAttr(c.candidate_id)}" data-job-id="${escAttr(c.joborder_id)}">
        <!-- CANDIDATO -->
        <td>
          <div style="display: flex; align-items: center; gap: 0.75rem;">
            <div style="width: 40px; height: 40px; border-radius: 50%; overflow: hidden; flex-shrink: 0; border: 1.5px solid var(--ael-line); background: #ffffff; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 6px rgba(0,0,0,0.04);">
              ${
                c.photo_url
                  ? `<img src="${escAttr(c.photo_url)}" alt="${escAttr(c.full_name)}" style="width: 100%; height: 100%; object-fit: cover;" />`
                  : `<div style="width: 100%; height: 100%; background: rgba(0, 91, 58, 0.12); color: var(--ael-green-dark); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 0.875rem;">
                      ${escHtml(
                        String(c.first_name || 'C')
                          .charAt(0)
                          .toUpperCase()
                      )}
                    </div>`
              }
            </div>
            <div>
              <div style="font-weight: 700; color: var(--ael-ink); font-size: 0.9375rem;">${escHtml(c.full_name)}</div>
              <div style="font-size: 0.75rem; color: var(--ael-muted);">
                ${escHtml([c.city, c.state].filter(Boolean).join(' - ') || 'Localidade não informada')}
              </div>
            </div>
          </div>
        </td>


        <!-- CONTATO -->
        <td>
          <div style="font-size: 0.8125rem; color: var(--ael-ink);">${escHtml(c.email || '—')}</div>
          <div style="font-size: 0.75rem; color: var(--ael-muted); margin-top: 2px;">
            ${escHtml(c.phone || '—')}
          </div>
        </td>

        <!-- VAGA E RECRUTADOR -->
        <td>
          <div style="font-weight: 600; font-size: 0.875rem; color: var(--ael-ink);">
            ${escHtml(c.job_title || '—')}
          </div>
          <div style="font-size: 0.75rem; color: ${isMyJob ? 'var(--ael-green-base)' : 'var(--ael-muted)'}; margin-top: 1px;">
            👤 ${escHtml(c.recruiter_name || 'Não atribuído')} ${isMyJob ? '<strong style="color:var(--ael-green-base);">(Sua Vaga)</strong>' : ''}
          </div>
        </td>

        <!-- DATA DE ENVIO -->
        <td>
          <div style="font-size: 0.8125rem; color: var(--ael-ink);">${formatDate(c.applied_at)}</div>
        </td>

        <!-- ETAPA DO PROCESSO COM SELECT RÁPIDO -->
        <td>
          <select class="form-control status-select" data-candidate-id="${escAttr(c.candidate_id)}" data-job-id="${escAttr(c.joborder_id)}" data-current-status="${escAttr(c.status_code)}" style="padding: 0.35rem 0.5rem; font-size: 0.8125rem; font-weight: 600; min-width: 130px; max-width: 160px;">
            <option value="100" ${c.status_code == 100 ? 'selected' : ''}>Novo / Recebido</option>
            <option value="200" ${c.status_code == 200 ? 'selected' : ''}>Contactado</option>
            <option value="300" ${c.status_code == 300 ? 'selected' : ''}>Em Triagem</option>
            <option value="500" ${c.status_code == 500 ? 'selected' : ''}>Entrevista</option>
            <option value="600" ${c.status_code == 600 ? 'selected' : ''}>Aprovado / Proposta</option>
            <option value="650" ${c.status_code == 650 ? 'selected' : ''}>Banco de Talentos</option>
            <option value="700" ${c.status_code == 700 ? 'selected' : ''}>Não Selecionado</option>
          </select>
        </td>

        <!-- AÇÕES -->
        <td style="text-align: right; white-space: nowrap;">
          <div class="table-actions" style="justify-content: flex-end; flex-wrap: nowrap; gap: 0.375rem;">
            ${
              c.whatsapp_link
                ? `
              <a href="${escAttr(c.whatsapp_link)}" target="_blank" class="btn-icon whatsapp" title="Conversar no WhatsApp (${escAttr(c.phone || '')})">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
              </a>`
                : ''
            }
            ${
              c.attachment_id
                ? `
              <button type="button" class="btn-icon js-open-attachment" data-attachment-id="${escAttr(c.attachment_id)}" title="Visualizar / Baixar Currículo">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>
              </button>`
                : ''
            }
            <button type="button" class="btn-icon view-detail-btn" data-id="${escAttr(c.candidate_id)}" title="Ver Perfil Completo">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>
        </td>
      </tr>
    `
    })
    .join('')
}

function bindCandidatesEvents(appEl, candidates, currentUser) {
  let searchQ = ''
  let jobFilter = ''
  let statusFilter = ''

  function filterAndRender() {
    let filtered = candidates

    if (jobFilter) {
      filtered = filtered.filter((c) => String(c.joborder_id) === String(jobFilter))
    }

    if (statusFilter) {
      filtered = filtered.filter((c) => String(c.status_code) === String(statusFilter))
    }

    if (searchQ) {
      const q = searchQ.toLowerCase()
      filtered = filtered.filter(
        (c) =>
          (c.full_name || '').toLowerCase().includes(q) ||
          (c.email || '').toLowerCase().includes(q) ||
          (c.phone || '').toLowerCase().includes(q) ||
          (c.city || '').toLowerCase().includes(q) ||
          (c.job_title || '').toLowerCase().includes(q) ||
          (c.recruiter_name || '').toLowerCase().includes(q)
      )
    }

    const tbody = document.getElementById('admin-candidates-tbody')
    const countEl = document.getElementById('cand-total-count')
    if (tbody) tbody.innerHTML = renderCandidatesRows(filtered, currentUser)
    if (countEl) countEl.textContent = `(${filtered.length} encontrados)`
    bindStatusSelects(appEl)
    bindAttachmentButtons(appEl)
  }

  document.getElementById('cand-filter-search')?.addEventListener('input', (e) => {
    searchQ = e.target.value.trim()
    filterAndRender()
  })

  document.getElementById('cand-filter-job')?.addEventListener('change', (e) => {
    jobFilter = e.target.value
    filterAndRender()
  })

  document.getElementById('cand-filter-status')?.addEventListener('change', (e) => {
    statusFilter = e.target.value
    filterAndRender()
  })

  bindStatusSelects(appEl)
  bindAttachmentButtons(appEl)
}

function bindAttachmentButtons(appEl) {
  appEl.querySelectorAll('.js-open-attachment').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await openAdminAttachment(btn.dataset.attachmentId)
      } catch (err) {
        if (isSessionInterrupted(err)) return
        showToast({ title: 'Erro', message: err.message || 'Não foi possível abrir o currículo.', type: 'error' })
      }
    })
  })
}

function bindStatusSelects(appEl) {
  appEl.querySelectorAll('.status-select').forEach((select) => {
    select.addEventListener('change', async (e) => {
      const candidateId = select.dataset.candidateId
      const jobId = select.dataset.jobId
      const newStatus = select.value
      const prevStatus = select.dataset.currentStatus || select.defaultValue

      const note = prompt('Deseja adicionar uma observação de triagem para o histórico? (Opcional):', '')
      if (note === null) {
        select.value = prevStatus
        return
      }

      select.disabled = true

      try {
        await adminUpdateCandidateStatus(candidateId, jobId, {
          status: newStatus,
          note: note ? note.trim() : '',
        })
        select.dataset.currentStatus = newStatus
        showToast({
          title: 'Status atualizado!',
          message: 'A etapa do candidato foi registrada com sua autoria.',
          type: 'success',
        })
      } catch (err) {
        if (isSessionInterrupted(err)) return
        select.value = prevStatus
        showToast({ title: 'Erro ao atualizar', message: err.message, type: 'error' })
      } finally {
        select.disabled = false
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

function escAttr(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function formatDate(d) {
  if (!d) return '—'
  try {
    return new Date(d).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return String(d)
  }
}
