/**
 * A&L Talent Admin — Formulário de Criação e Edição de Vagas
 */

import {
  adminCreateDepartment,
  adminCreateJob,
  adminGetDepartments,
  adminGetJob,
  adminGetUsers,
  adminUpdateJob,
  getAdminToken,
  getAdminUser,
  isSessionInterrupted,
} from '../../api.js'
import { bindAdminLayoutEvents, renderAdminLayout } from '../../components/AdminLayout.js'
import { openShareJobModal } from '../../components/ShareJobModal.js'
import { showToast } from '../../components/Toast.js'
import { navigate } from '../../router.js'
import { isJobPublished, parseJobId } from '../../utils/jobs.js'

const JOB_TYPES = [
  ['Full Time', 'CLT / Efetivo (Full Time)'],
  ['PJ', 'Prestador de Serviços (PJ)'],
  ['Estágio', 'Estágio'],
  ['Temporário', 'Temporário / Obra'],
]

export async function renderAdminJobForm({ id: rawId }, appEl) {
  // null vem da nova tentativa em "Nova Vaga" (id já normalizado): não é edição
  const isEditing = rawId !== undefined && rawId !== null
  // ID da URL só segue adiante se for numérico
  const id = isEditing ? parseJobId(rawId) : null
  let existingJob = null
  let departments = []
  let recruiters = []
  const layoutOptions = { title: isEditing ? 'Editar Vaga' : 'Nova Vaga', activeRoute: '/admin/jobs' }

  if (isEditing && !id) {
    appEl.innerHTML = renderAdminLayout(renderNotFound(), layoutOptions)
    bindAdminLayoutEvents(appEl)
    return
  }

  try {
    const [deptRes, usersRes, jobRes] = await Promise.all([
      adminGetDepartments(),
      // A lista de usuários é exclusiva do Super Admin; os demais perfis seguem sem ela
      adminGetUsers().catch((err) => {
        if (isSessionInterrupted(err)) throw err
        return { users: [] }
      }),
      isEditing ? adminGetJob(id) : Promise.resolve(null),
    ])
    if (!appEl.isConnected) return
    departments = deptRes.departments || []
    recruiters = usersRes.users || []
    if (isEditing) {
      existingJob = jobRes?.job
      if (!existingJob) throw new Error('Os dados da vaga não foram recebidos.')
    }
  } catch (err) {
    if (isSessionInterrupted(err) || !appEl.isConnected) return
    // Nunca abrir o formulário vazio: salvar sobrescreveria a vaga com dados em branco
    appEl.innerHTML = renderAdminLayout(renderLoadError(err, isEditing), layoutOptions)
    bindAdminLayoutEvents(appEl)
    // A nova tentativa monta o formulário aqui mesmo: a limpeza dela fica com esta tela
    let retryCleanup = null
    appEl.querySelector('#job-form-retry-btn')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true
      retryCleanup = await renderAdminJobForm({ id }, appEl)
    })
    return () => retryCleanup?.()
  }

  const job = existingJob || {
    title: '',
    description: '',
    notes: '',
    type: 'Full Time',
    city: 'Parauapebas',
    state: 'PA',
    company_department_id: '',
    recruiter_id: '',
    openings: 1,
    status: 'Active-Share',
    public: 1,
  }

  const isPublicChecked = isJobPublished(job)
  const currentRecruiterId = job.recruiter_id ? String(job.recruiter_id) : ''
  const recruiterOptions = recruiters.filter((u) => u.is_active || String(u.user_id) === currentRecruiterId)
  const isRecruiterListed = recruiterOptions.some((u) => String(u.user_id) === currentRecruiterId)
  // Sem a lista de usuários não há o que escolher: apenas exibe o responsável atual
  const isRecruiterLocked = isEditing && !recruiterOptions.length

  const content = `
    <div style="max-width: 800px; margin-inline: auto;">
      <!-- Breadcrumb -->
      <div style="display: flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; color: var(--ael-muted); margin-bottom: 1.5rem;">
        <a href="#/admin/jobs" style="color: var(--ael-muted); text-decoration: none;">Vagas</a>
        <span>›</span>
        <span style="color: var(--ael-ink); font-weight: 600;">${isEditing ? 'Editar Vaga' : 'Nova Vaga'}</span>
      </div>

      <div class="data-card">
        <div class="data-card-header" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.75rem;">
          <div>
            <div class="data-card-title">${isEditing ? `Editar Vaga #${escHtml(id)}` : 'Cadastrar Nova Oportunidade'}</div>
            <span style="font-size: 0.8125rem; color: var(--ael-muted);">Preencha os dados da oportunidade</span>
          </div>
          ${
            isEditing
              ? `
            <button type="button" class="btn btn-outline btn-sm" id="form-share-job-btn" style="display: inline-flex; align-items: center; gap: 0.35rem;">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
              <span>Compartilhar Vaga</span>
            </button>
          `
              : ''
          }
        </div>

        <form id="admin-job-form" class="job-form-body">
          <!-- TÍTULO -->
          <div class="form-group">
            <label class="form-label" for="job-title">Título da Vaga *</label>
            <input
              id="job-title"
              name="title"
              type="text"
              class="form-control"
              placeholder="Ex: Engenheiro de Planejamento, Assistente Administrativo..."
              value="${escAttr(job.title)}"
              maxlength="64"
              required
            />
          </div>

          <!-- GRID: DEPARTAMENTO + RECRUTADOR -->
          <div class="job-form-grid-2">
            <div class="form-group">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
                <label class="form-label" style="margin-bottom: 0;" for="job-department">Departamento / Área *</label>
                <button type="button" id="quick-add-dept-btn" style="font-size: 0.75rem; color: var(--ael-green-base); font-weight: 600; cursor: pointer;">
                  + Nova área
                </button>
              </div>
              <select id="job-department" name="department_id" class="form-control" required>
                <option value="">Selecione o departamento</option>
                ${departments
                  .map(
                    (d) => `
                  <option value="${escAttr(d.company_department_id)}" ${String(d.company_department_id) === String(job.company_department_id) ? 'selected' : ''}>
                    ${escHtml(d.name)}
                  </option>
                `
                  )
                  .join('')}
              </select>
            </div>

            <div class="form-group">
              <label class="form-label" for="job-recruiter">Recrutador(a) Responsável</label>
              <select id="job-recruiter" name="recruiter_id" class="form-control" ${isRecruiterLocked ? 'disabled' : ''}>
                ${currentRecruiterId ? '' : `<option value="">${isRecruiterLocked ? 'Não atribuído' : 'Selecione o(a) recrutador(a)'}</option>`}
                ${
                  currentRecruiterId && !isRecruiterListed
                    ? `<option value="${escAttr(currentRecruiterId)}" selected>${escHtml(job.recruiter_name || `Usuário #${currentRecruiterId}`)}</option>`
                    : ''
                }
                ${recruiterOptions
                  .map(
                    (u) => `
                  <option value="${escAttr(u.user_id)}" ${String(u.user_id) === currentRecruiterId ? 'selected' : ''}>
                    ${escHtml(u.full_name)} (${escHtml(u.role)})
                  </option>
                `
                  )
                  .join('')}
              </select>
              ${isRecruiterLocked ? '<div class="form-hint">Apenas o Super Administrador pode alterar o responsável.</div>' : ''}
            </div>
          </div>

          <!-- GRID: REGIME, CIDADE, ESTADO, VAGAS -->
          <div class="job-form-grid-4">
            <div class="form-group">
              <label class="form-label" for="job-type">Regime de Contratação</label>
              <select id="job-type" name="type" class="form-control">
                ${
                  // Tipo fora da lista (ex.: cadastrado no OpenCATS) vira opção extra para não ser trocado ao salvar
                  JOB_TYPES.some(([value]) => value === job.type)
                    ? ''
                    : `<option value="${escAttr(job.type)}" selected>${escHtml(job.type || 'Não informado')}</option>`
                }
                ${JOB_TYPES.map(([value, label]) => `<option value="${value}" ${job.type === value ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
            </div>

            <div class="form-group">
              <label class="form-label" for="job-city">Cidade *</label>
              <input
                id="job-city"
                name="city"
                type="text"
                class="form-control"
                placeholder="Ex: Parauapebas..."
                value="${escAttr(job.city)}"
                maxlength="64"
                required
              />
            </div>

            <div class="form-group">
              <label class="form-label" for="job-state">UF *</label>
              <input
                id="job-state"
                name="state"
                type="text"
                class="form-control"
                placeholder="PA"
                maxlength="2"
                value="${escAttr(job.state)}"
                required
              />
            </div>

            <div class="form-group">
              <label class="form-label" for="job-openings">Nº Vagas</label>
              <input
                id="job-openings"
                name="openings"
                type="number"
                min="1"
                max="9999"
                class="form-control"
                value="${escAttr(job.openings || 1)}"
                required
              />
            </div>
          </div>

          <!-- DESCRIÇÃO -->
          <div class="form-group">
            <label class="form-label" for="job-desc">Descrição da Oportunidade (Atividades, Requisitos, Benefícios) *</label>
            <textarea
              id="job-desc"
              name="description"
              rows="8"
              class="form-control"
              placeholder="Descreva as responsabilidades, requisitos obrigatórios, diferenciais e benefícios oferecidos..."
              style="resize: vertical; font-family: inherit; line-height: 1.6;"
              required
            >${escHtml(job.description || '')}</textarea>
            <div class="form-hint">Dica: Use tópicos e quebras de linha para deixar o texto limpo para os candidatos.</div>
          </div>

          <!-- NOTAS INTERNAS (PRIVADAS) -->
          <div class="form-group">
            <label class="form-label" for="job-notes">Observações Internas do RH <span style="font-weight:400;color:var(--ael-muted);">(visível apenas para a equipe)</span></label>
            <textarea
              id="job-notes"
              name="notes"
              rows="2"
              class="form-control"
              placeholder="Ex: Alinhado com Gestor Carlos · Foco em candidatos com experiência em mina"
              style="resize: vertical; font-family: inherit; line-height: 1.6;"
            >${escHtml(job.notes || '')}</textarea>
          </div>

          <!-- SWITCH DE PUBLICAÇÃO -->
          <div style="
            background: rgba(0,91,58,0.06);
            border: 1.5px solid rgba(0,91,58,0.20);
            border-radius: var(--ael-radius-lg);
            padding: 1.25rem;
            margin-bottom: 2rem;
            display: flex;
            align-items: center;
            justify-content: space-between;
          ">
            <div>
              <div style="font-weight: 700; color: var(--ael-ink); font-size: 0.9375rem;">Publicar no Portal de Carreiras</div>
              <div style="font-size: 0.8125rem; color: var(--ael-muted);">
                Se desmarcado, a vaga fica salva como rascunho / oculta do mural público.
                ${isEditing ? `<br>Situação atual: <strong>${escHtml(getStatusLabel(job))}</strong>. Só muda se você alterar esta chave.` : ''}
              </div>
            </div>
            <label class="switch" style="position: relative; display: inline-block; width: 48px; height: 26px;">
              <input type="checkbox" id="job-is-public" ${isPublicChecked ? 'checked' : ''} style="opacity: 0; width: 0; height: 0;">
              <span class="slider" style="
                position: absolute; cursor: pointer; inset: 0;
                background-color: #ccc; transition: .3s; border-radius: 34px;
              "></span>
            </label>
          </div>

          <!-- BOTÕES DE AÇÃO -->
          <div style="display: flex; gap: 1rem; justify-content: flex-end; border-top: 1px solid var(--ael-line); padding-top: 1.5rem;">
            <a href="#/admin/jobs" class="btn btn-ghost">Cancelar</a>
            <button type="submit" class="btn btn-primary btn-lg" id="job-submit-btn">
              <span>${isEditing ? 'Salvar Alterações' : 'Criar e Publicar Vaga'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  `

  appEl.innerHTML = renderAdminLayout(content, layoutOptions)

  bindAdminLayoutEvents(appEl)
  // Limpeza chamada pelo router ao sair desta tela (inclusive na troca de sessão)
  return bindFormEvents(appEl, { isEditing, id, job })
}

function getStatusLabel(job) {
  if (job.status === 'Closed' || job.status === 'Canceled') return 'Encerrada'
  if (job.status === 'On Hold') return 'Pausada'
  return isJobPublished(job) ? 'Publicada' : job.status
}

function renderNotFound() {
  return `
    <div class="empty-state" role="alert">
      <div class="empty-state-icon">⚠️</div>
      <h3>Vaga não encontrada</h3>
      <p>O endereço desta vaga é inválido. Volte para a lista e escolha a vaga novamente.</p>
      <a href="#/admin/jobs" class="btn btn-outline" style="margin-top: 1.25rem;">Voltar para Vagas</a>
    </div>
  `
}

function renderLoadError(err, isEditing) {
  return `
    <div class="empty-state" role="alert">
      <div class="empty-state-icon">⚠️</div>
      <h3>${isEditing ? 'Não foi possível abrir esta vaga' : 'Não foi possível abrir o formulário'}</h3>
      <p>${escHtml(err?.message || 'Erro ao carregar os dados. Tente novamente.')}</p>
      <div style="display: flex; gap: 0.75rem; justify-content: center; flex-wrap: wrap; margin-top: 1.25rem;">
        <button type="button" class="btn btn-primary" id="job-form-retry-btn">Tentar novamente</button>
        <a href="#/admin/jobs" class="btn btn-outline">Voltar para Vagas</a>
      </div>
    </div>
  `
}

/** Lê os valores atuais dos campos, com as mesmas chaves do payload da API */
function readFormValues() {
  const value = (fieldId) => document.getElementById(fieldId).value
  return {
    title: value('job-title').trim(),
    department_id: value('job-department'),
    recruiter_id: value('job-recruiter') || null,
    type: value('job-type'),
    city: value('job-city').trim(),
    state: value('job-state').trim().toUpperCase(),
    openings: Number(value('job-openings')),
    description: value('job-desc').trim(),
    notes: value('job-notes').trim(),
    is_public: document.getElementById('job-is-public').checked,
  }
}

/**
 * Na edição envia só o que o usuário alterou: o servidor preserva o restante
 * (status, publicação e valores legados que o formulário não representa).
 */
function buildUpdatePayload(values, initialValues, job) {
  const changed = Object.entries(values).filter(([field, value]) => value !== initialValues[field])
  const payload = { title: values.title, ...Object.fromEntries(changed) }

  if (payload.is_public === false) {
    const isClosed = job.status === 'Closed' || job.status === 'Canceled'
    payload.status = isClosed ? job.status : 'On Hold'
  }
  return payload
}

// ─── Rascunho de sessão expirada ───────────────────────────────
// Se a sessão vencer ao salvar, ou terminar/trocar com o formulário aberto (ex.:
// logout em outra aba), o que foi digitado fica guardado nesta aba e é devolvido
// ao mesmo usuário quando ele reabrir o mesmo formulário.
const DRAFT_KEY = 'ael_admin_job_draft'
const FIELD_IDS = {
  title: 'job-title',
  department_id: 'job-department',
  recruiter_id: 'job-recruiter',
  type: 'job-type',
  city: 'job-city',
  state: 'job-state',
  openings: 'job-openings',
  description: 'job-desc',
  notes: 'job-notes',
}

function saveDraft(draft) {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

function restoreDraft(userId, jobId) {
  let draft = null
  try {
    draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null')
  } catch {
    return
  }
  if (!draft || draft.userId !== userId || draft.jobId !== jobId) return
  sessionStorage.removeItem(DRAFT_KEY)

  for (const [field, value] of Object.entries(draft.changed)) {
    if (field === 'is_public') document.getElementById('job-is-public').checked = value
    else if (FIELD_IDS[field]) document.getElementById(FIELD_IDS[field]).value = value ?? ''
  }
  showToast({
    title: 'Alterações recuperadas',
    message: 'Recuperamos o que você havia digitado. Confira e salve novamente.',
    type: 'success',
  })
}

function bindFormEvents(appEl, { isEditing, id, job }) {
  const form = document.getElementById('admin-job-form')
  const submitBtn = document.getElementById('job-submit-btn')
  const isPublicToggle = document.getElementById('job-is-public')
  const slider = isPublicToggle?.nextElementSibling
  const initialValues = readFormValues()
  const userId = getAdminUser()?.user_id
  const sessionToken = getAdminToken()
  const jobId = isEditing ? String(id) : 'new'
  let isDraftSaved = false
  restoreDraft(userId, jobId)

  const getChangedValues = () =>
    Object.fromEntries(Object.entries(readFormValues()).filter(([f, v]) => v !== initialValues[f]))

  if (isPublicToggle && slider) {
    const updateSlider = () => {
      slider.style.backgroundColor = isPublicToggle.checked ? 'var(--ael-green-base)' : '#ccc'
    }
    isPublicToggle.addEventListener('change', updateSlider)
    updateSlider()
  }

  // Quick Add Departamento
  document.getElementById('quick-add-dept-btn')?.addEventListener('click', async () => {
    const name = prompt('Digite o nome da nova Área / Departamento:')
    if (!name?.trim()) return

    try {
      const res = await adminCreateDepartment(name.trim())
      if (!appEl.isConnected) return
      showToast({ title: 'Área criada!', message: `Departamento "${name}" adicionado.`, type: 'success' })

      const select = document.getElementById('job-department')
      const newOpt = document.createElement('option')
      newOpt.value = res.department.company_department_id
      newOpt.textContent = res.department.name
      newOpt.selected = true
      select.appendChild(newOpt)
    } catch (err) {
      if (isSessionInterrupted(err)) return
      showToast({ title: 'Erro', message: err.message, type: 'error' })
    }
  })

  // Compartilhar Vaga
  document.getElementById('form-share-job-btn')?.addEventListener('click', () => openShareJobModal(job))

  // Submit
  form?.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (submitBtn.disabled) return

    const values = readFormValues()
    const payload = isEditing
      ? buildUpdatePayload(values, initialValues, job)
      : { ...values, status: values.is_public ? 'Active-Share' : 'On Hold' }

    submitBtn.disabled = true
    submitBtn.querySelector('span').textContent = isEditing ? 'Salvando...' : 'Criando...'

    try {
      if (isEditing) {
        await adminUpdateJob(id, payload)
        showToast({ title: 'Vaga atualizada!', message: 'As alterações foram salvas com sucesso.', type: 'success' })
      } else {
        await adminCreateJob(payload)
        showToast({ title: 'Vaga criada!', message: 'A vaga já está visível para a equipe.', type: 'success' })
      }
      // Se o usuário já saiu da tela durante o salvamento, não o puxa de volta
      if (appEl.isConnected) navigate('/admin/jobs')
    } catch (err) {
      if (err.status === 401) {
        const changed = Object.fromEntries(Object.entries(values).filter(([f, v]) => v !== initialValues[f]))
        isDraftSaved = saveDraft({ userId, jobId, changed })
        if (isDraftSaved) {
          showToast({
            title: 'Suas alterações foram guardadas',
            message: 'Depois de entrar, abra este formulário novamente para recuperá-las.',
            type: 'info',
          })
        }
      }
      if (isSessionInterrupted(err)) return
      showToast({ title: 'Erro ao salvar', message: err.message || 'Verifique os dados.', type: 'error' })
      submitBtn.disabled = false
      submitBtn.querySelector('span').textContent = isEditing ? 'Salvar Alterações' : 'Criar e Publicar Vaga'
    }
  })

  // Ao sair da tela: se a sessão de quem digitou terminou ou foi trocada, guarda
  // o que não foi salvo. O rascunho leva o usuário que digitou e só volta para ele.
  return () => {
    if (isDraftSaved || !userId || getAdminToken() === sessionToken) return
    if (!form?.isConnected) return
    let changed = {}
    try {
      changed = getChangedValues()
    } catch {
      return
    }
    if (!Object.keys(changed).length) return
    isDraftSaved = saveDraft({ userId, jobId, changed })
    // Mesmo usuário com nova sessão: a tela é reaberta e recupera o rascunho na hora
    const isSameUserBack = getAdminToken() && getAdminUser()?.user_id === userId
    if (isDraftSaved && !isSameUserBack) {
      showToast({
        title: 'Suas alterações foram guardadas',
        message: 'A sessão foi encerrada com a vaga aberta. Entre novamente e abra este formulário para recuperá-las.',
        type: 'info',
      })
    }
  }
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escAttr(s) {
  return escHtml(s).replace(/'/g, '&#39;')
}
