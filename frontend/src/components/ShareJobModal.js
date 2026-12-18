/**
 * A&L Talent — Modal de Compartilhamento de Vagas
 * Permite ao recrutador gerar e copiar links oficiais de candidatura,
 * compartilhar em redes sociais (WhatsApp, LinkedIn, Telegram, Email),
 * copiar posts formatados e baixar QR Code para canteiros de obra/murais.
 */

import { isJobPublished, parseJobId } from '../utils/jobs.js'
import { generateQRCodeSVG } from '../utils/qrcode.js'
import { showToast } from './Toast.js'

let modalRootEl = null
let closeActiveModal = null

// Sessões do navegador: login/logout em outra aba fecha o modal aberto
const SESSION_STORAGE_KEYS = new Set(['ael_admin_token', 'ael_candidate_token'])

/** Fecha o modal, se estiver aberto (troca de tela ou de sessão) */
export function closeShareJobModal() {
  closeActiveModal?.()
}

export function openShareJobModal(job) {
  if (!job) return
  // Links só com ID numérico de vaga
  const jobId = parseJobId(job.joborder_id ?? job.id)
  if (!jobId) return
  closeShareJobModal()

  if (!modalRootEl) {
    modalRootEl = document.createElement('div')
    modalRootEl.id = 'share-job-modal-root'
    document.body.appendChild(modalRootEl)
  }

  const title = job.title || 'Vaga Sem Título'
  const department = job.department_name || job.department || 'Geral'
  const location = [job.city, job.state].filter(Boolean).join(' - ') || 'Parauapebas - PA'
  const type = job.type || 'CLT'

  const isClosed = job.status === 'Closed' || job.status === 'Canceled'
  const isHold = job.status === 'On Hold'
  const isPublic = !isClosed && !isHold && isJobPublished(job)

  // Geração de links normalizados
  const baseHref = window.location.href.split('#')[0].replace(/\/$/, '')
  const jobUrl = `${baseHref}/#/jobs/${jobId}`
  const applyUrl = `${baseHref}/#/jobs/${jobId}/apply`

  // Mensagem pré-formatada para WhatsApp
  const whatsAppMsg = `🚀 *VAGA ABERTA NA A&L ENGENHARIA!*

Estamos com processo seletivo aberto para:
*${title}*
🏢 *Área:* ${department}
📍 *Localidade:* ${location}
💼 *Regime:* ${type}

Confira todos os detalhes e inscreva-se pelo link oficial:
👉 ${jobUrl}

_Compartilhe com quem possa se interessar!_`

  // Texto completo para redes sociais / grupos
  const socialPost = `🚀 OPORTUNIDADE DE TRABALHO NA A&L ENGENHARIA!

Estamos contratando para a posição:
📌 Cargo: ${title}
🏢 Departamento: ${department}
📍 Local: ${location}
💼 Contratação: ${type}

Venha construir o futuro com a A&L Engenharia!
Confira os requisitos completos e envie seu currículo pelo link oficial:
🔗 ${jobUrl}

Inscrição direta: ${applyUrl}`

  // Assunto e corpo para E-mail
  const emailSubject = `Oportunidade na A&L Engenharia: ${title}`
  const emailBody = `Olá,\n\nA A&L Engenharia está com vaga aberta para o cargo de "${title}" (${location}).\n\nPara conferir os detalhes e se candidatar, acesse o link oficial:\n${jobUrl}\n\nAtenciosamente,\nEquipe de Recrutamento & Seleção A&L`

  const whatsAppUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsAppMsg)}`
  const linkedInUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(jobUrl)}`
  const telegramUrl = `https://t.me/share/url?url=${encodeURIComponent(jobUrl)}&text=${encodeURIComponent(`Vaga Aberta na A&L Engenharia: ${title}`)}`
  const mailtoUrl = `mailto:?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`

  // Gera SVG do QR Code de forma nativa e offline
  const qrSvg = generateQRCodeSVG(jobUrl, 150)

  // Status Pill / Alerta
  let statusBanner = ''
  if (isPublic) {
    statusBanner = `
      <div class="share-status-banner success">
        <span class="status-indicator-dot online"></span>
        <div>
          <strong>Vaga Ativa e Publicada:</strong> O link está online e pronto para receber candidaturas de qualquer candidato.
        </div>
      </div>
    `
  } else if (isHold) {
    statusBanner = `
      <div class="share-status-banner warning">
        <span class="status-indicator-dot warning"></span>
        <div>
          <strong>Vaga Pausada pelo RH:</strong> Candidatos que acessarem verão o aviso de que as inscrições estão temporariamente suspensas.
        </div>
      </div>
    `
  } else {
    statusBanner = `
      <div class="share-status-banner error">
        <span class="status-indicator-dot error"></span>
        <div>
          <strong>Vaga Encerrada:</strong> O processo seletivo foi finalizado e novos cadastros não serão aceitos.
        </div>
      </div>
    `
  }

  modalRootEl.innerHTML = `
    <div class="admin-modal-backdrop" id="share-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="share-modal-title">
      <div class="admin-modal share-modal-container">
        
        <!-- HEADER -->
        <div class="admin-modal-header">
          <div>
            <div class="share-modal-badge">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
              <span>Divulgação de Vaga</span>
            </div>
            <h3 id="share-modal-title" class="share-modal-title">${escHtml(title)}</h3>
            <div class="share-modal-subtitle">
              <span>${escHtml(department)}</span> · <span>${escHtml(location)}</span> · <span>${escHtml(type)}</span>
            </div>
          </div>
          <button type="button" class="btn-icon" id="share-modal-close-btn" title="Fechar (Esc)">✕</button>
        </div>

        <!-- BODY -->
        <div class="admin-modal-body" style="padding: 1.5rem; display: flex; flex-direction: column; gap: 1.25rem;">
          
          ${statusBanner}

          <!-- SEÇÃO 1: LINKS OFICIAIS -->
          <div class="share-card">
            <div class="share-card-header">
              <span class="share-card-step">1</span>
              <div>
                <h4 class="share-card-heading">Links Oficiais para Divulgação</h4>
                <p class="share-card-desc">Compartilhe o link da página ou o atalho direto para o formulário de candidatura.</p>
              </div>
            </div>

            <div class="share-inputs-stack">
              <!-- Link da Vaga (Principal) -->
              <div class="share-input-block">
                <label class="share-field-label" for="share-job-url-input">
                  <span>Página da Vaga (Recomendado)</span>
                  <small style="color: var(--ael-muted);">Apresenta descrição, requisitos e formulário</small>
                </label>
                <div class="share-input-group">
                  <input type="text" id="share-job-url-input" class="form-control share-url-input" value="${escHtml(jobUrl)}" readonly />
                  <button type="button" class="btn btn-primary share-copy-btn" data-target="share-job-url-input" title="Copiar link para o clipboard">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                    <span>Copiar Link</span>
                  </button>
                  <a href="${escHtml(jobUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline share-open-btn" title="Abrir em nova aba">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                  </a>
                </div>
              </div>

              <!-- Link Direto de Inscrição -->
              <div class="share-input-block">
                <label class="share-field-label" for="share-apply-url-input">
                  <span>Formulário Direto de Inscrição</span>
                  <small style="color: var(--ael-muted);">Abre direto na etapa de envio de currículo</small>
                </label>
                <div class="share-input-group">
                  <input type="text" id="share-apply-url-input" class="form-control share-url-input" value="${escHtml(applyUrl)}" readonly />
                  <button type="button" class="btn btn-outline share-copy-btn" data-target="share-apply-url-input" title="Copiar link direto de inscrição">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                    <span>Copiar Inscrição</span>
                  </button>
                  <a href="${escHtml(applyUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline share-open-btn" title="Abrir formulário direto">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                  </a>
                </div>
              </div>
            </div>
          </div>

          <!-- SEÇÃO 2: COMPARTILHAMENTO RÁPIDO EM 1 CLIQUE -->
          <div class="share-card">
            <div class="share-card-header">
              <span class="share-card-step">2</span>
              <div>
                <h4 class="share-card-heading">Compartilhar em 1 Clique</h4>
                <p class="share-card-desc">Envie diretamente para candidatos ou publique nas redes sociais profissionais.</p>
              </div>
            </div>

            <div class="share-social-grid">
              <!-- WhatsApp -->
              <a href="${escHtml(whatsAppUrl)}" target="_blank" rel="noopener noreferrer" class="share-social-btn whatsapp" id="share-whatsapp-btn">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M17.472 14.382c-.301-.15-1.78-.878-2.056-.979-.275-.1-.476-.15-.676.15-.2.301-.776.979-.951 1.18-.175.201-.351.226-.652.075-1.93-.966-3.197-1.733-4.468-3.92-.17-.293.17-.272.487-.905.076-.15.038-.276-.019-.376-.057-.101-.677-1.632-.927-2.237-.244-.588-.493-.509-.677-.518-.175-.01-.376-.01-.577-.01-.201 0-.527.075-.802.376s-1.054 1.03-1.054 2.511c0 1.482 1.079 2.912 1.23 3.113.15.201 2.122 3.24 5.141 4.544 2.127.919 2.955.981 4.004.825.64-.095 1.78-.727 2.031-1.43.251-.703.251-1.306.176-1.431-.076-.126-.276-.201-.577-.352zm-5.466 7.618a9.92 9.92 0 0 1-5.06-1.385l-.363-.215-3.762.986 1.004-3.666-.237-.376a9.92 9.92 0 0 1-1.523-5.344c0-5.485 4.462-9.948 9.948-9.948 2.657 0 5.155 1.034 7.034 2.912a9.887 9.887 0 0 1 2.913 7.036c0 5.486-4.463 9.95-9.954 9.95zm8.47-18.423A11.85 11.85 0 0 0 12.006 0C5.385 0 0 5.384 0 12.006c0 2.112.551 4.175 1.598 6.002L0 24l6.166-1.564a11.95 11.95 0 0 0 5.84 1.517h.005c6.621 0 12.006-5.385 12.006-12.007 0-3.208-1.25-6.224-3.541-8.517z"/>
                </svg>
                <span>WhatsApp</span>
              </a>

              <!-- LinkedIn -->
              <a href="${escHtml(linkedInUrl)}" target="_blank" rel="noopener noreferrer" class="share-social-btn linkedin" id="share-linkedin-btn">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.46 8.76a1.64 1.64 0 1 0 0-3.28 1.64 1.64 0 0 0 0 3.28m1.39 9.74v-8.37H5.07v8.37h2.78z"/>
                </svg>
                <span>LinkedIn</span>
              </a>

              <!-- Telegram -->
              <a href="${escHtml(telegramUrl)}" target="_blank" rel="noopener noreferrer" class="share-social-btn telegram" id="share-telegram-btn">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 0 0-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.52 2.77-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z"/>
                </svg>
                <span>Telegram</span>
              </a>

              <!-- Email -->
              <a href="${escHtml(mailtoUrl)}" class="share-social-btn email" id="share-email-btn">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>
                </svg>
                <span>E-mail</span>
              </a>
            </div>
          </div>

          <!-- SEÇÃO 3: POST FORMATADO & QR CODE -->
          <div style="display: grid; grid-template-columns: 1fr auto; gap: 1.25rem; align-items: stretch;" class="share-bottom-grid">
            
            <!-- Box de Post Pronto -->
            <div class="share-card" style="display: flex; flex-direction: column;">
              <div class="share-card-header" style="margin-bottom: 0.75rem;">
                <span class="share-card-step">3</span>
                <div style="flex: 1; display: flex; justify-content: space-between; align-items: center;">
                  <div>
                    <h4 class="share-card-heading">Post para Redes Sociais</h4>
                    <p class="share-card-desc">Texto estruturado pronto para colar em grupos ou feeds.</p>
                  </div>
                </div>
              </div>

              <textarea id="share-social-post-textarea" class="share-post-preview" readonly rows="5">${escHtml(socialPost)}</textarea>

              <button type="button" class="btn btn-outline btn-sm share-copy-post-btn" id="share-copy-post-btn" style="margin-top: 0.75rem; align-self: flex-start;">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                <span>Copiar Mensagem Formatada</span>
              </button>
            </div>

            <!-- Box QR Code -->
            <div class="share-card qr-card" style="min-width: 200px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;">
              <div style="font-size: 0.75rem; font-weight: 700; color: var(--ael-dark-surface); margin-bottom: 0.5rem; text-transform: uppercase; letter-spacing: 0.5px;">
                QR Code para Mural
              </div>
              
              <div class="qr-wrapper" id="share-qr-svg-container" style="background: #ffffff; padding: 8px; border-radius: var(--ael-radius-sm); border: 1px solid var(--ael-line); box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
                ${qrSvg}
              </div>

              <button type="button" class="btn btn-ghost btn-sm" id="share-download-qr-btn" style="margin-top: 0.65rem; font-size: 0.75rem; color: var(--ael-green-base);">
                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                <span>Baixar Imagem</span>
              </button>
            </div>

          </div>

        </div>

        <!-- FOOTER -->
        <div class="admin-modal-footer" style="justify-content: space-between;">
          <div style="font-size: 0.75rem; color: var(--ael-muted);">
            ID da Vaga: <strong>#${escHtml(jobId)}</strong>
          </div>
          <button type="button" class="btn btn-primary" id="share-modal-confirm-btn">
            Concluído
          </button>
        </div>

      </div>
    </div>
  `

  bindShareModalEvents(modalRootEl, job, jobUrl, socialPost)
}

function bindShareModalEvents(rootEl, job, jobUrl, socialPost) {
  function closeModal() {
    rootEl.innerHTML = ''
    document.removeEventListener('keydown', handleKeyDown)
    window.removeEventListener('hashchange', closeModal)
    window.removeEventListener('storage', handleStorage)
    if (closeActiveModal === closeModal) closeActiveModal = null
  }

  function handleKeyDown(e) {
    if (e.key === 'Escape') closeModal()
  }

  function handleStorage(e) {
    if (e.key === null || SESSION_STORAGE_KEYS.has(e.key)) closeModal()
  }

  closeActiveModal = closeModal
  document.addEventListener('keydown', handleKeyDown)
  // O modal fica em document.body: não pode sobreviver à troca de tela ou de sessão
  window.addEventListener('hashchange', closeModal)
  window.addEventListener('storage', handleStorage)

  // Fechar ao clicar no X ou Concluído
  rootEl.querySelector('#share-modal-close-btn')?.addEventListener('click', closeModal)
  rootEl.querySelector('#share-modal-confirm-btn')?.addEventListener('click', closeModal)

  // Fechar ao clicar no backdrop (fora do container)
  rootEl.querySelector('#share-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'share-modal-backdrop') {
      closeModal()
    }
  })

  // Copiar links dos inputs
  rootEl.querySelectorAll('.share-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const inputId = btn.dataset.target
      const input = rootEl.querySelector(`#${inputId}`)
      if (!input) return

      const textToCopy = input.value
      try {
        await copyToClipboard(textToCopy)
        showCopyFeedback(btn, '✓ Copiado!')
        showToast({
          title: 'Link copiado!',
          message: 'O link foi copiado para sua área de transferência.',
          type: 'success',
        })
      } catch (err) {
        // fallback selecao manual
        input.select()
        document.execCommand('copy')
        showCopyFeedback(btn, '✓ Copiado!')
        showToast({ title: 'Copiado!', message: 'Link copiado.', type: 'success' })
      }
    })
  })

  // Copiar post formatado
  const copyPostBtn = rootEl.querySelector('#share-copy-post-btn')
  copyPostBtn?.addEventListener('click', async () => {
    try {
      await copyToClipboard(socialPost)
      showCopyFeedback(copyPostBtn, '✓ Post Copiado!')
      showToast({
        title: 'Post copiado com sucesso!',
        message: 'A mensagem formatada está pronta para ser colada no WhatsApp, grupos ou redes.',
        type: 'success',
      })
    } catch {
      const textarea = rootEl.querySelector('#share-social-post-textarea')
      textarea?.select()
      document.execCommand('copy')
      showCopyFeedback(copyPostBtn, '✓ Post Copiado!')
    }
  })

  // Baixar QR Code como PNG
  const downloadQrBtn = rootEl.querySelector('#share-download-qr-btn')
  downloadQrBtn?.addEventListener('click', () => {
    const svgEl = rootEl.querySelector('#share-qr-svg-container svg')
    if (!svgEl) return

    downloadSvgAsPng(svgEl, `vaga_${job.joborder_id || job.id}_qrcode.png`, job.title)
  })
}

/**
 * Utilitário para copiar texto com suporte a navegadores modernos e fallback
 */
async function copyToClipboard(text) {
  if (navigator?.clipboard?.writeText) {
    return navigator.clipboard.writeText(text)
  }
  const textArea = document.createElement('textarea')
  textArea.value = text
  textArea.style.position = 'fixed'
  textArea.style.left = '-999999px'
  document.body.appendChild(textArea)
  textArea.focus()
  textArea.select()
  document.execCommand('copy')
  textArea.remove()
  return Promise.resolve()
}

/**
 * Feedback temporário visual no botão
 */
function showCopyFeedback(button, feedbackText) {
  const originalHtml = button.innerHTML
  button.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
    <span>${feedbackText}</span>
  `
  button.classList.add('btn-success-temporary')
  setTimeout(() => {
    button.innerHTML = originalHtml
    button.classList.remove('btn-success-temporary')
  }, 2200)
}

/**
 * Converte o SVG do QR Code para imagem PNG para download
 */
function downloadSvgAsPng(svgElement, fileName, jobTitle) {
  const svgData = new XMLSerializer().serializeToString(svgElement)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const img = new Image()

  // Tamanho com margem e cabeçalho bonito
  const qrSize = 500
  const padding = 40
  const headerHeight = 70
  canvas.width = qrSize + padding * 2
  canvas.height = qrSize + padding * 2 + headerHeight

  img.onload = () => {
    // Fundo branco
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    // Borda institucional
    ctx.strokeStyle = '#005b3a'
    ctx.lineWidth = 4
    ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20)

    // Cabeçalho institucional
    ctx.fillStyle = '#003922'
    ctx.font = 'bold 24px Inter, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('A&L ENGENHARIA — OPORTUNIDADE', canvas.width / 2, 45)

    ctx.fillStyle = '#4b5563'
    ctx.font = '16px Inter, sans-serif'
    const shortTitle = jobTitle.length > 38 ? jobTitle.slice(0, 35) + '...' : jobTitle
    ctx.fillText(shortTitle, canvas.width / 2, 75)

    // Desenha o QR Code
    ctx.drawImage(img, padding, headerHeight + padding, qrSize, qrSize)

    // Rodapé
    ctx.fillStyle = '#00874a'
    ctx.font = 'bold 16px Inter, sans-serif'
    ctx.fillText('Escaneie com a câmera do celular para se inscrever', canvas.width / 2, canvas.height - 25)

    // Download do PNG
    const a = document.createElement('a')
    a.download = fileName
    a.href = canvas.toDataURL('image/png')
    document.body.appendChild(a)
    a.click()
    a.remove()

    showToast({
      title: 'QR Code baixado!',
      message: 'A imagem em alta resolução foi salva para impressão.',
      type: 'success',
    })
  }

  img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)))
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
