import { adminGetTalentPoolCandidateDetail, isSessionInterrupted, openAdminAttachment } from '../api.js'
import { pickResumeAttachment } from '../utils/attachments.js'
import { describeEducationLevel } from '../utils/educationLevels.js'
import { describeExperienceTime, experienceSectionHtml } from '../utils/experiences.js'
import { showToast } from './Toast.js'

/**
 * Retorna o markup do botão de visualizar candidato (ícone de olho)
 */
export function renderViewCandidateButton(candidateId, title = 'Ver Perfil Completo') {
  return `
    <button type="button" class="btn-icon view-detail-btn" data-id="${escAttr(candidateId)}" title="${escAttr(title)}">
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>
  `
}

/**
 * Retorna a casca HTML do modal de detalhes do candidato
 */
export function renderCandidateDetailModal(modalId = 'cand-detail-modal') {
  return `
    <!-- MODAL DE DETALHES COMPLETOS DO CANDIDATO -->
    <div id="${modalId}" class="admin-modal-backdrop" style="display: none;">
      <div class="admin-modal" style="max-width: 720px; max-height: 88vh; overflow-y: auto;">
        <div class="admin-modal-header">
          <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink);" id="modal-cand-title">Perfil Profissional</h3>
          <button id="close-detail-modal-btn" class="btn-icon" style="border: none;" title="Fechar">✕</button>
        </div>
        <div class="admin-modal-body" id="modal-cand-body">
          <div style="text-align: center; padding: 2rem; color: var(--ael-muted);">Carregando...</div>
        </div>
      </div>
    </div>
  `
}

/**
 * Constrói o HTML interno do perfil do candidato com todas as seções ricas
 */
export function renderCandidateDetailHtml(c) {
  const ex = c.extra_fields || {}
  const apps = c.applications || []
  const acts = c.activities || []
  const atts = c.attachments || []
  const resumeAttachment = pickResumeAttachment(c)
  const mainAttachmentId = resumeAttachment?.id
  const skills = Array.isArray(c.key_skills)
    ? c.key_skills
    : typeof c.key_skills === 'string' && c.key_skills.trim()
      ? c.key_skills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : []

  return `
    <!-- HEADER CANDIDATO COM FOTO -->
    <div style="display: flex; align-items: center; gap: 1.25rem; margin-bottom: 1.5rem; padding: 1.25rem; background: rgba(0, 91, 58, 0.04); border-radius: var(--ael-radius-lg); border: 1px solid var(--ael-line);">
      <div style="width: 68px; height: 68px; border-radius: 50%; overflow: hidden; flex-shrink: 0; border: 2.5px solid var(--ael-green-base); background: #ffffff; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 12px rgba(0,0,0,0.06);">
        ${
          c.photo_url
            ? `<img src="${escAttr(c.photo_url)}" alt="${escAttr(c.full_name)}" style="width: 100%; height: 100%; object-fit: cover;" />`
            : `<div style="width: 100%; height: 100%; background: var(--ael-green-base); color: #ffffff; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 1.5rem;">
                ${escHtml(
                  String(c.first_name || 'C')
                    .charAt(0)
                    .toUpperCase()
                )}
              </div>`
        }
      </div>
      <div>
        <h2 style="font-size: 1.25rem; font-weight: 800; color: var(--ael-ink); margin: 0;">
          ${escHtml(c.full_name)}
        </h2>
        <div style="font-size: 0.8125rem; color: var(--ael-muted); margin-top: 0.25rem;">
          ${escHtml(c.email1 || c.email || 'Sem e-mail')} · ${escHtml(c.phone_cell || c.phone || 'Sem telefone')}
        </div>
        <div style="font-size: 0.8125rem; color: var(--ael-ink); font-weight: 600; margin-top: 0.25rem;">
          📍 ${escHtml(c.city || 'Não informada')} - ${escHtml(c.state || 'PA')}
        </div>
      </div>
    </div>

    <!-- DISPONIBILIDADE E PRETENSÃO -->
    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-bottom: 1.25rem; font-size: 0.875rem;">
      <div>
        <span style="color: var(--ael-muted); display: block; font-size: 0.75rem;">Disponibilidade</span>
        <span>Mudança: <strong>${c.can_relocate ? 'Sim' : 'Não'}</strong></span><br>
        <span>Viagens: <strong>${escHtml(ex['Disponibilidade para Viagens'] || 'Não informado')}</strong></span>
      </div>
      <div>
        <span style="color: var(--ael-muted); display: block; font-size: 0.75rem;">Pretensão Salarial</span>
        <span>${c.desired_pay ? `R$ ${Number(c.desired_pay).toLocaleString('pt-BR')}` : 'A combinar'}</span>
      </div>
    </div>

    <!-- CURRÍCULO ANEXADO -->
    ${
      mainAttachmentId
        ? `
      <div style="margin-bottom: 1.25rem; display: flex; gap: 0.75rem; align-items: center; background: rgba(0, 91, 58, 0.06); padding: 0.75rem 1rem; border-radius: var(--ael-radius-md); border: 1px solid rgba(0, 91, 58, 0.15);">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color: var(--ael-green-base); flex-shrink: 0;"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>
        <div style="flex: 1;">
          <div style="font-weight: 700; font-size: 0.875rem; color: var(--ael-ink);">Currículo Anexado</div>
          <div style="font-size: 0.75rem; color: var(--ael-muted);">${escHtml(resumeAttachment?.filename || 'Documento do Candidato')}</div>
        </div>
        <button type="button" class="btn btn-sm btn-primary js-open-attachment" data-attachment-id="${escAttr(mainAttachmentId)}" style="gap: 0.35rem; font-size: 0.75rem; padding: 0.35rem 0.75rem;">
          📄 Abrir / Baixar
        </button>
      </div>
    `
        : ''
    }

    <!-- CAMPOS EXTRAS E QUALIFICAÇÕES -->
    <div style="background: var(--ael-surface); border-radius: var(--ael-radius-md); padding: 1rem; margin-bottom: 1.25rem; font-size: 0.875rem;">
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem;">
        <div><strong>Área de Interesse:</strong> ${escHtml(ex['Area de Interesse'] || 'Geral')}</div>
        <div><strong>Cargo Desejado:</strong> ${escHtml(ex['Cargo Desejado'] || 'Não informado')}</div>
        <div><strong>Escolaridade:</strong> ${escHtml(describeEducationLevel(ex['Escolaridade']))}</div>
        <div><strong>Tempo Experiência:</strong> ${escHtml(describeExperienceTime(ex['Tempo de Experiencia']))}</div>
        <div><strong>Curso:</strong> ${escHtml(ex['Curso'] || 'Não informado')}</div>
        <div><strong>Instituição:</strong> ${escHtml(ex['Instituicao de Ensino'] || 'Não informada')}</div>
        <div><strong>CNH:</strong> ${escHtml(ex['CNH'] || 'Não possui')}</div>
        <div><strong>Empresa Atual:</strong> ${escHtml(c.current_employer || 'Não informada')}</div>
      </div>
    </div>

    <!-- RESUMO PROFISSIONAL -->
    ${
      c.notes
        ? `
      <div style="margin-bottom: 1.25rem;">
        <span style="color: var(--ael-muted); display: block; font-size: 0.75rem; margin-bottom: 0.25rem;">Resumo Profissional</span>
        <p style="font-size: 0.875rem; color: var(--ael-ink); line-height: 1.6; background: #ffffff; border: 1px solid var(--ael-line); border-radius: var(--ael-radius-md); padding: 0.75rem; margin: 0;">
          ${escHtml(c.notes)}
        </p>
      </div>
    `
        : ''
    }

    <!-- EXPERIÊNCIA PROFISSIONAL -->
    ${experienceSectionHtml(c)}

    <!-- COMPETÊNCIAS TÉCNICAS -->
    ${
      skills.length
        ? `
      <div style="margin-bottom: 1.25rem;">
        <span style="color: var(--ael-muted); display: block; font-size: 0.75rem; margin-bottom: 0.35rem;">Competências Técnicas</span>
        <div style="display: flex; flex-wrap: wrap; gap: 0.375rem;">
          ${skills
            .map(
              (s) => `
            <span style="background: rgba(0,91,58,0.1); color: var(--ael-green-dark); font-size: 0.75rem; padding: 0.25rem 0.5rem; border-radius: 4px; font-weight: 600;">
              ${escHtml(String(s).trim())}
            </span>
          `
            )
            .join('')}
        </div>
      </div>
    `
        : ''
    }

    <!-- CANDIDATURAS / PROCESSOS SELETIVOS -->
    <div style="margin-bottom: 1.25rem;">
      <span style="font-size: 0.8125rem; font-weight: 700; color: var(--ael-ink); display: block; margin-bottom: 0.5rem;">
        Processos Seletivos em Andamento (${apps.length})
      </span>
      ${
        apps.length
          ? `
        <div style="display: flex; flex-direction: column; gap: 0.5rem;">
          ${apps
            .map(
              (a) => `
            <div style="display: flex; justify-content: space-between; align-items: center; background: #ffffff; border: 1px solid var(--ael-line); padding: 0.625rem 0.875rem; border-radius: var(--ael-radius-md); font-size: 0.8125rem;">
              <div>
                <strong>${escHtml(a.job_title)}</strong>
                <span style="color: var(--ael-muted);">(${escHtml(a.job_city || 'Parauapebas')})</span>
              </div>
              <span class="status-pill green">${escHtml(a.status_label || 'Em Triagem')}</span>
            </div>
          `
            )
            .join('')}
        </div>
      `
          : `<div style="font-size: 0.8125rem; color: var(--ael-muted);">Nenhuma vaga vinculada ainda.</div>`
      }
    </div>

    <!-- HISTÓRICO DE ATIVIDADES -->
    <div>
      <span style="font-size: 0.8125rem; font-weight: 700; color: var(--ael-ink); display: block; margin-bottom: 0.5rem;">
        Histórico de Atividades
      </span>
      <div style="display: flex; flex-direction: column; gap: 0.375rem; font-size: 0.75rem;">
        ${
          acts.length
            ? acts
                .map(
                  (act) => `
              <div style="color: var(--ael-text); display: flex; gap: 0.5rem;">
                <span style="color: var(--ael-muted); min-width: 110px;">${formatDate(act.date_created)}:</span>
                <span>${escHtml(act.notes)}</span>
              </div>
            `
                )
                .join('')
            : `<div style="color: var(--ael-muted);">Nenhuma atividade registrada.</div>`
        }
      </div>
    </div>
  `
}

/**
 * Vincula os eventos para abrir, preencher e fechar o modal de detalhes do candidato
 */
export function bindCandidateDetailModalEvents(containerEl, modalId = 'cand-detail-modal') {
  const detailModal = document.getElementById(modalId)
  if (!detailModal || !containerEl) return

  containerEl.addEventListener('click', async (e) => {
    // 1. Abrir modal ao clicar em .view-detail-btn
    const viewBtn = e.target.closest('.view-detail-btn')
    if (viewBtn) {
      const id = viewBtn.dataset.id
      if (!id) return
      detailModal.style.display = 'flex'
      const bodyEl = detailModal.querySelector('#modal-cand-body')
      const titleEl = detailModal.querySelector('#modal-cand-title')
      if (titleEl) titleEl.textContent = 'Perfil Profissional'
      if (bodyEl) {
        bodyEl.innerHTML = `
          <div style="text-align: center; padding: 3rem 1.5rem; color: var(--ael-muted);">
            <div style="display: inline-block; width: 32px; height: 32px; border: 3px solid var(--ael-line); border-top-color: var(--ael-green-base); border-radius: 50%; animation: spin 0.8s linear infinite; margin-bottom: 0.75rem;"></div>
            <div>Carregando perfil completo...</div>
          </div>
        `
      }

      try {
        const res = await adminGetTalentPoolCandidateDetail(id)
        const cand = res.candidate
        if (titleEl) titleEl.textContent = cand.full_name || 'Perfil Profissional'
        if (bodyEl) bodyEl.innerHTML = renderCandidateDetailHtml(cand)
      } catch (err) {
        if (bodyEl) {
          bodyEl.innerHTML = `<div style="color: var(--ael-red); padding: 2rem; text-align: center; font-weight: 500;">${escHtml(err.message || 'Erro ao carregar detalhes do candidato.')}</div>`
        }
      }
      return
    }

    // 2. Abrir currículo de dentro do modal
    const attachmentBtn = e.target.closest(`#${modalId} .js-open-attachment`)
    if (attachmentBtn) {
      const attId = attachmentBtn.dataset.attachmentId
      if (attId) {
        try {
          await openAdminAttachment(attId)
        } catch (err) {
          if (isSessionInterrupted(err)) return
          showToast({ title: 'Erro', message: err.message || 'Não foi possível abrir o currículo.', type: 'error' })
        }
      }
      return
    }

    // 3. Fechar modal clicando no botão "✕" ou no fundo (backdrop)
    if (e.target === detailModal || e.target.closest('#close-detail-modal-btn')) {
      detailModal.style.display = 'none'
      return
    }
  })

  // Fechar com tecla ESC
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && detailModal && detailModal.style.display === 'flex') {
      detailModal.style.display = 'none'
    }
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
  return escHtml(s)
}

function formatDate(str) {
  try {
    return new Date(str).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
  } catch {
    return ''
  }
}
