/**
 * A&L Talent — Formulário em 6 Etapas do Banco de Talentos
 * Suporta:
 * - Múltiplas Formações Acadêmicas (+ Adicionar Outra)
 * - Múltiplas Experiências Profissionais (+ Adicionar Outra + Resumo)
 * - Candidatura Direta a Vagas (job_id)
 * - Auto-complete ao digitar e-mail cadastrado
 * Rota: #/talent-pool/register e #/jobs/:id/apply
 */

import {
  candidateGetMe,
  getCandidateToken,
  getFilters,
  getJob,
  lookupCandidate,
  registerTalentPool,
  setCandidateAuth,
} from '../api.js'
import {
  bindCategoryPicker,
  getCategoryPickerValues,
  renderCnhPicker,
  renderInterestAreaPicker,
  setCategoryPickerError,
} from '../components/CategoryPicker.js'
import { showToast } from '../components/Toast.js'
import { CNH_NONE, parseCnh, parseList, serializeList } from '../utils/categories.js'
import {
  educationCourseLabel as courseLabel,
  describeEducationLevel,
  educationOptionsHtml,
  educationRequiresCourse,
  educationStatusFor,
  educationValidationError as educationStepError,
  emptyEducation,
} from '../utils/educationLevels.js'
import {
  emptyExperience,
  experienceValidationError,
  isBlankExperience,
  sanitizeExperiences,
} from '../utils/experiences.js'
import { parseJobId } from '../utils/jobs.js'
import { validateResumeFile } from '../utils/uploadValidation.js'

const SUGGESTED_SKILLS = [
  'Excel Avançado',
  'AutoCAD',
  'Power BI',
  'MS Project',
  'SAP / ERP',
  'NR-10',
  'NR-35',
  'NR-12',
  'NR-18',
  'Gestão de Obras',
  'Planejamento Físico-Financeiro',
  'Terraplenagem',
  'Pavimentação Asfáltica',
  'Drenagem & Saneamento',
  'Topografia',
  'Controle Tecnológico / Laboratório',
  'Segurança do Trabalho',
  'Gestão de Equipes',
  'Operação de Escavadeira / Trator',
  'Manutenção Pesada',
  'Suprimentos & Compras',
  'Faturamento & Medições',
]

export async function renderTalentPoolRegister(params, appEl) {
  // ID da vaga vindo da URL: só numérico. Em /jobs/:id/apply um ID inválido
  // mostra "vaga não encontrada"; um ?job_id= inválido é apenas ignorado.
  if (params?.id !== undefined && !parseJobId(params.id)) {
    appEl.innerHTML = jobNotFoundState()
    return
  }
  const jobId =
    parseJobId(params?.id) ||
    parseJobId(new URLSearchParams(window.location.hash.split('?')[1] || '').get('job_id')) ||
    null
  let targetJob = null
  let jobUnavailableOnLoad = false
  let interestAreas = []
  let loggedInCandidate = null
  // Sessão aberta, mas o perfil não carregou (rede/servidor): o formulário viria em branco e o
  // envio substituiria resumo e experiências salvos. O envio fica bloqueado até recarregar.
  let profileLoadFailed = false
  const candidateToken = getCandidateToken()

  try {
    const [filtersRes, jobRes, meRes] = await Promise.all([
      getFilters(),
      jobId
        ? getJob(jobId).catch((err) => {
            // 404: a vaga foi encerrada ou removida; outros erros não indicam que ela não existe
            if (err?.status === 404) jobUnavailableOnLoad = true
            return null
          })
        : Promise.resolve(null),
      candidateToken
        ? candidateGetMe().catch((err) => {
            // 401/403: sessão inválida — a API não deixaria alterar o cadastro existente
            if (![401, 403].includes(err?.status)) profileLoadFailed = true
            return null
          })
        : Promise.resolve(null),
    ])
    interestAreas = filtersRes.interest_areas || []
    if (jobRes?.job) {
      targetJob = jobRes.job
    }
    if (meRes?.success && meRes.candidate) {
      loggedInCandidate = meRes.candidate
    }
  } catch (err) {
    console.error('Erro ao inicializar formulário:', err)
  }
  if (!appEl.isConnected) return

  // Estado do formulário pré-preenchido com os dados do candidato logado
  const formData = {
    is_authenticated: Boolean(loggedInCandidate),
    first_name: loggedInCandidate?.first_name || '',
    last_name: loggedInCandidate?.last_name || '',
    email: loggedInCandidate?.email || '',
    phone: loggedInCandidate?.phone || '',
    city: loggedInCandidate?.city || '',
    state: loggedInCandidate?.state || 'PA',
    linkedin: loggedInCandidate?.linkedin || '',
    // Áreas já salvas do candidato + departamento da vaga desejada
    interest_area: serializeList([...parseList(loggedInCandidate?.interest_area), targetJob?.department]),
    desired_role: targetJob?.title || loggedInCandidate?.desired_role || '',
    desired_pay: loggedInCandidate?.desired_pay || '',
    travel_availability: loggedInCandidate?.travel_availability || 'Total (Qualquer região)',
    driver_license: serializeList(parseCnh(loggedInCandidate?.driver_license)) || CNH_NONE,
    can_relocate: loggedInCandidate?.can_relocate ? '1' : '0',
    educations: loggedInCandidate?.educations?.length ? loggedInCandidate.educations : [emptyEducation()],
    // Experiência é opcional: um cartão vazio é oferecido, mas cartões em branco nunca são enviados
    experiences: loggedInCandidate?.experiences?.length
      ? loggedInCandidate.experiences.map((e) => ({ ...e }))
      : [emptyExperience()],
    // "Não possuo experiência profissional / Busco meu primeiro emprego" (opcional)
    no_experience: Boolean(loggedInCandidate?.no_experience),
    notes: loggedInCandidate?.notes || '',
    key_skills: loggedInCandidate?.key_skills || [],
    consent_lgpd: Boolean(loggedInCandidate),
    resume: null,
    photo: null,
    photo_url: loggedInCandidate?.photo_url || null,
    photo_preview_url: null,
  }

  // Experiências já gravadas: as que o candidato não alterou continuam aceitas como estão
  const savedExperiences = (loggedInCandidate?.experiences || []).map((e) => ({ ...e }))

  let currentStep = 1
  const totalSteps = 6
  const lookupDone = false
  const alreadyAppliedToJob = Boolean(
    targetJob &&
      loggedInCandidate?.applications?.some(
        (a) => Number(a.joborder_id) === Number(targetJob.joborder_id || targetJob.id || jobId)
      )
  )
  let showAlreadyRegisteredScreen = Boolean(loggedInCandidate && !targetJob)

  function render() {
    if (alreadyAppliedToJob && loggedInCandidate && targetJob) {
      appEl.innerHTML = `
        <div style="background: var(--ael-surface); min-height: calc(100vh - 80px); padding-top: calc(var(--ael-header-h) + 2rem); padding-bottom: 5rem; display: flex; align-items: center;">
          <div class="container" style="max-width: 680px; margin-inline: auto;">
            <div class="data-card" style="padding: 3.5rem 2.5rem; text-align: center; border: 1.5px solid var(--ael-green-base); box-shadow: 0 10px 30px rgba(0, 91, 58, 0.08);">
              <div style="
                width: 72px; height: 72px; border-radius: 50%;
                background: rgba(0, 230, 118, 0.15); color: var(--ael-green-dark);
                display: flex; align-items: center; justify-content: center;
                margin-inline: auto; margin-bottom: 1.5rem; font-size: 2.25rem; font-weight: 800;
              ">✓</div>

              <span class="badge badge-accent" style="margin-bottom: 1rem; font-size: 0.8125rem; padding: 0.35rem 0.875rem;">
                Candidatura Já Realizada
              </span>

              <h1 style="font-size: clamp(1.6rem, 3vw, 2rem); font-weight: 800; color: var(--ael-ink); margin-bottom: 0.75rem; line-height: 1.25;">
                Você já está inscrito nesta vaga!
              </h1>

              <p style="color: var(--ael-text); font-size: 1rem; line-height: 1.6; margin-bottom: 2rem;">
                Olá, <strong>${escHtml(loggedInCandidate.first_name)} ${escHtml(loggedInCandidate.last_name || '')}</strong>!<br>
                Identificamos que seu cadastro com o e-mail <strong>${escHtml(loggedInCandidate.email)}</strong> já possui uma inscrição confirmada para a vaga <strong>"${escHtml(targetJob.title)}"</strong>.
              </p>

              <div style="display: flex; gap: 1rem; justify-content: center; flex-wrap: wrap;">
                <a href="#/candidato" class="btn btn-primary btn-lg">
                  👤 Acessar Meu Painel de Candidato
                </a>
                <a href="#/jobs" class="btn btn-outline btn-lg">
                  ⚡ Ver Outras Vagas
                </a>
              </div>
            </div>
          </div>
        </div>
      `
      return
    }

    if (showAlreadyRegisteredScreen && loggedInCandidate) {
      appEl.innerHTML = `
        <div style="background: var(--ael-surface); min-height: calc(100vh - 80px); padding-top: calc(var(--ael-header-h) + 2rem); padding-bottom: 5rem; display: flex; align-items: center;">
          <div class="container" style="max-width: 680px; margin-inline: auto;">
            <div class="data-card" style="padding: 3.5rem 2.5rem; text-align: center; border: 1.5px solid var(--ael-green-base); box-shadow: 0 10px 30px rgba(0, 91, 58, 0.08);">
              <div style="
                width: 72px; height: 72px; border-radius: 50%;
                background: rgba(0, 230, 118, 0.15); color: var(--ael-green-dark);
                display: flex; align-items: center; justify-content: center;
                margin-inline: auto; margin-bottom: 1.5rem; font-size: 2.25rem; font-weight: 800;
              ">✓</div>

              <span class="badge badge-accent" style="margin-bottom: 1rem; font-size: 0.8125rem; padding: 0.35rem 0.875rem;">
                Perfil Ativo no Banco de Talentos
              </span>

              <h1 style="font-size: clamp(1.6rem, 3vw, 2rem); font-weight: 800; color: var(--ael-ink); margin-bottom: 0.75rem; line-height: 1.25;">
                Você já faz parte do Banco de Talentos oficial da A&L!
              </h1>

              <p style="color: var(--ael-text); font-size: 1rem; line-height: 1.6; margin-bottom: 2rem;">
                Olá, <strong>${escHtml(loggedInCandidate.first_name)} ${escHtml(loggedInCandidate.last_name || '')}</strong>!<br>
                Seu cadastro profissional está ativo com o e-mail <strong>${escHtml(loggedInCandidate.email)}</strong>. Nossa equipe de Recursos Humanos consulta continuamente essa base para novos projetos e oportunidades operacionais e de engenharia.
              </p>

              <div style="
                background: rgba(0, 91, 58, 0.04);
                border: 1px solid var(--ael-line);
                border-radius: var(--ael-radius-lg);
                padding: 1.25rem;
                margin-bottom: 2rem;
                text-align: left;
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
                gap: 1rem;
              ">
                <div>
                  <div style="font-size: 0.75rem; color: var(--ael-muted); font-weight: 600;">Área de Interesse</div>
                  <div style="font-weight: 700; color: var(--ael-ink); font-size: 0.9375rem;">${escHtml(loggedInCandidate.interest_area || 'Geral')}</div>
                </div>
                <div>
                  <div style="font-size: 0.75rem; color: var(--ael-muted); font-weight: 600;">Cargo Desejado</div>
                  <div style="font-weight: 700; color: var(--ael-ink); font-size: 0.9375rem;">${escHtml(loggedInCandidate.desired_role || 'Não especificado')}</div>
                </div>
                <div>
                  <div style="font-size: 0.75rem; color: var(--ael-muted); font-weight: 600;">Localidade</div>
                  <div style="font-weight: 700; color: var(--ael-ink); font-size: 0.9375rem;">${escHtml([loggedInCandidate.city, loggedInCandidate.state].filter(Boolean).join(' - ') || 'Parauapebas - PA')}</div>
                </div>
              </div>

              <div style="display: flex; gap: 1rem; justify-content: center; flex-wrap: wrap;">
                <a href="#/candidato" class="btn btn-primary btn-lg">
                  👤 Acessar Meu Painel de Candidato
                </a>
                <a href="#/jobs" class="btn btn-outline btn-lg" id="btn-ver-vagas-cadastrado">
                  ⚡ Ver Vagas Abertas
                </a>
              </div>

              <div style="margin-top: 2rem; padding-top: 1.5rem; border-top: 1px solid var(--ael-line); font-size: 0.8125rem; color: var(--ael-muted);">
                Deseja revisar ou preencher o formulário passo a passo novamente? 
                <button type="button" id="btn-show-full-form" style="background: none; border: none; color: var(--ael-green-base); font-weight: 700; text-decoration: underline; cursor: pointer; padding: 0;">
                  Clique aqui para abrir o formulário
                </button>
              </div>
            </div>
          </div>
        </div>
      `
      document.getElementById('btn-show-full-form')?.addEventListener('click', () => {
        showAlreadyRegisteredScreen = false
        render()
      })
      return
    }

    appEl.innerHTML = `
      <div style="background: var(--ael-surface); min-height: 100vh; padding-top: calc(var(--ael-header-h) + 2rem); padding-bottom: 5rem;">
        <div class="container" style="max-width: 780px; margin-inline: auto;">

          <!-- BANNER DE CANDIDATURA DIRETA A VAGA (SE APLICÁVEL) -->
          ${
            targetJob
              ? `
            <div style="
              background: linear-gradient(135deg, var(--ael-green-dark), var(--ael-green-base));
              border-radius: var(--ael-radius-lg);
              padding: 1.25rem 1.5rem;
              margin-bottom: 1.5rem;
              color: #ffffff;
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 1rem;
              flex-wrap: wrap;
              box-shadow: 0 4px 16px rgba(0, 48, 30, 0.15);
            ">
              <div>
                <div style="font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: var(--ael-green-accent);">
                  Candidatura para Oportunidade Aberta
                </div>
                <div style="font-size: 1.25rem; font-weight: 800; color: #ffffff; margin-top: 0.15rem;">
                  ${escHtml(targetJob.title)}
                </div>
                <div style="font-size: 0.8125rem; color: rgba(255,255,255,0.85); margin-top: 0.25rem;">
                  ${escHtml(targetJob.department || 'Geral')} · ${escHtml([targetJob.city, targetJob.state].filter(Boolean).join(' - ') || 'Parauapebas - PA')}
                </div>
              </div>
              <div style="font-size: 0.75rem; background: rgba(255,255,255,0.15); padding: 0.35rem 0.75rem; border-radius: 999px; font-weight: 600;">
                Perfil integrado ao Banco de Talentos
              </div>
            </div>
          `
              : ''
          }
          ${
            jobUnavailableOnLoad
              ? `<div role="status" data-testid="job-closed-notice" style="background: #FFF4E5; color: #7A4B00; border-radius: var(--ael-radius-lg); padding: 1rem 1.25rem; margin-bottom: 1.5rem; font-size: 0.9375rem; line-height: 1.5;">
              <strong>Esta vaga não está mais aceitando candidaturas.</strong><br>
              Você ainda pode cadastrar seu perfil no Banco de Talentos para ser considerado em outras oportunidades. <a href="#/jobs" style="color: inherit; font-weight: 700;">Ver vagas abertas</a>
            </div>`
              : ''
          }

          <!-- Breadcrumb & Header -->
          <div style="text-align: center; margin-bottom: 2rem;">
            <div style="display: inline-flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; color: var(--ael-muted); margin-bottom: 0.75rem;">
              <a href="#/talent-pool" style="color: var(--ael-green-base); text-decoration: none; font-weight: 700;">Banco de Talentos</a>
              <span>›</span>
              <span style="color: var(--ael-ink); font-weight: 600;">${targetJob ? 'Inscrição na Vaga' : 'Cadastro de Perfil'}</span>
            </div>
            <h1 style="font-size: clamp(1.75rem, 3.5vw, 2.25rem); font-weight: 800; color: var(--ael-ink);">
              ${targetJob ? `Candidatura: ${escHtml(targetJob.title)}` : 'Faça Parte do Time A&L'}
            </h1>
            <p style="color: var(--ael-muted); font-size: 0.9375rem; margin-top: 0.25rem;">
              Preencha seu perfil profissional estruturado. Se já possui cadastro, digite seu e-mail para carregar seus dados.
            </p>
          </div>

          <!-- PROGRESS BAR -->
          <div class="data-card" style="padding: 1.25rem 1.5rem; margin-bottom: 1.5rem;">

            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
              <span style="font-size: 0.875rem; font-weight: 700; color: var(--ael-ink);">
                Etapa ${currentStep} de ${totalSteps}: <span style="color: var(--ael-green-base);">${getStepTitle(currentStep)}</span>
              </span>
              <span style="font-size: 0.8125rem; font-weight: 700; color: var(--ael-green-base);">
                ${Math.round((currentStep / totalSteps) * 100)}%
              </span>
            </div>
            <div style="width: 100%; height: 8px; background: rgba(0,0,0,0.06); border-radius: 999px; overflow: hidden;">
              <div style="
                height: 100%;
                width: ${(currentStep / totalSteps) * 100}%;
                background: linear-gradient(90deg, var(--ael-green-base), var(--ael-green-accent));
                border-radius: 999px;
                transition: width 0.3s ease;
              "></div>
            </div>
          </div>

          <!-- CARD FORMULÁRIO -->
          <div class="data-card" style="padding: 2rem;">
            <form id="talent-pool-form">
              ${renderStepContent(currentStep, formData)}

              <!-- BOTÕES DE NAVEGAÇÃO -->
              <div style="
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-top: 2.5rem;
                padding-top: 1.5rem;
                border-top: 1px solid var(--ael-line);
              ">
                ${
                  currentStep > 1
                    ? `
                  <button type="button" class="btn btn-outline" id="prev-step-btn">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m15 18-6-6 6-6"/></svg>
                    <span>Voltar</span>
                  </button>
                `
                    : `<div></div>`
                }

                ${
                  currentStep < totalSteps
                    ? `
                  <button type="button" class="btn btn-primary btn-lg" id="next-step-btn">
                    <span>Avançar Etapa</span>
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m9 18 6-6-6-6"/></svg>
                  </button>
                `
                    : `
                  <button type="submit" class="btn btn-primary btn-lg" id="submit-talent-btn" style="box-shadow: 0 4px 16px rgba(0, 230, 118, 0.3);">
                    <span>${targetJob ? 'Confirmar Candidatura & Salvar Perfil' : 'Concluir Cadastro no Banco de Talentos'}</span>
                  </button>
                `
                }
              </div>
            </form>
          </div>

        </div>
      </div>
    `
    bindEvents()
  }

  function getStepTitle(step) {
    switch (step) {
      case 1:
        return 'Dados Pessoais & Contato'
      case 2:
        return 'Interesse Profissional'
      case 3:
        return 'Formação Acadêmica'
      case 4:
        return 'Experiência Profissional & Resumo'
      case 5:
        return 'Competências & Habilidades'
      case 6:
        return 'Revisão & Finalização'
      default:
        return ''
    }
  }

  function renderStepContent(step, data) {
    switch (step) {
      case 1:
        return `
          <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink); margin-bottom: 1.5rem;">
            1. Dados Pessoais & Informações de Contato
          </h3>

          ${
            data.is_authenticated
              ? `
            <div style="background: rgba(0, 91, 58, 0.08); border: 1.5px solid var(--ael-green-base); border-radius: var(--ael-radius-md); padding: 0.875rem 1.25rem; margin-bottom: 1.5rem; display: flex; align-items: center; gap: 0.75rem;">
              <div style="font-size: 1.25rem;">🔒</div>
              <div>
                <div style="font-weight: 700; color: var(--ael-green-dark); font-size: 0.875rem;">
                  Você está conectado como ${escHtml(data.email)}
                </div>
                <div style="font-size: 0.75rem; color: var(--ael-muted); margin-top: 0.15rem;">
                  Seus dados cadastrados foram carregados automaticamente do seu perfil ativo.
                </div>
              </div>
            </div>
          `
              : ''
          }

          <!-- FOTO DE PERFIL (OPCIONAL) -->
          <div style="display: flex; align-items: center; gap: 1.25rem; margin-bottom: 1.5rem; padding: 1rem 1.25rem; background: rgba(0, 91, 58, 0.04); border-radius: var(--ael-radius-md); border: 1px solid var(--ael-line);">
            <div style="width: 60px; height: 60px; border-radius: 50%; overflow: hidden; border: 2px solid var(--ael-green-base); background: #ffffff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;" id="tp-photo-preview-wrap">
              ${
                data.photo_preview_url || data.photo_url
                  ? `<img src="${escAttr(data.photo_preview_url || data.photo_url)}" alt="Foto" style="width: 100%; height: 100%; object-fit: cover;" id="tp-photo-img" />`
                  : `<span style="font-size: 1.5rem; color: var(--ael-muted);" id="tp-photo-placeholder">👤</span>`
              }
            </div>
            <div style="flex: 1;">
              <div style="font-weight: 700; font-size: 0.875rem; color: var(--ael-ink);">Foto de Perfil (Opcional)</div>
              <div style="font-size: 0.75rem; color: var(--ael-muted); margin-bottom: 0.5rem;">Adicione uma foto para enriquecer seu currículo profissional (JPG, PNG ou WEBP).</div>
              <label for="tp-photo-input" class="btn btn-sm btn-outline" style="cursor: pointer; display: inline-flex; align-items: center; gap: 0.35rem;">
                <span>📷 Selecionar Foto</span>
              </label>
              <input type="file" id="tp-photo-input" accept="image/png, image/jpeg, image/webp" style="display: none;" />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="tp-email">E-mail * <span style="font-weight:400;color:var(--ael-muted);">(seu e-mail principal para contato)</span></label>
            <input id="tp-email" name="email" type="email" class="form-control" placeholder="seu.email@exemplo.com" value="${escAttr(data.email)}" ${data.is_authenticated ? 'readonly' : ''} required />
            <div id="tp-email-feedback" style="display: none; margin-top: 0.5rem;"></div>
          </div>


          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
            <div class="form-group">
              <label class="form-label" for="tp-first-name">Nome *</label>
              <input id="tp-first-name" name="first_name" type="text" class="form-control" placeholder="Seu nome" value="${escAttr(data.first_name)}" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="tp-last-name">Sobrenome *</label>
              <input id="tp-last-name" name="last_name" type="text" class="form-control" placeholder="Seu sobrenome completo" value="${escAttr(data.last_name)}" required />
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1.2fr 1fr; gap: 1rem;">
            <div class="form-group">
              <label class="form-label" for="tp-phone">WhatsApp / Celular com DDD *</label>
              <input id="tp-phone" name="phone" type="tel" class="form-control" placeholder="(94) 99123-4567" value="${escAttr(data.phone)}" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="tp-state">Estado (UF) *</label>
              <select id="tp-state" name="state" class="form-control" required>
                <option value="PA" ${data.state === 'PA' ? 'selected' : ''}>PA - Pará</option>
                <option value="MG" ${data.state === 'MG' ? 'selected' : ''}>MG - Minas Gerais</option>
                <option value="MA" ${data.state === 'MA' ? 'selected' : ''}>MA - Maranhão</option>
                <option value="TO" ${data.state === 'TO' ? 'selected' : ''}>TO - Tocantins</option>
                <option value="GO" ${data.state === 'GO' ? 'selected' : ''}>GO - Goiás</option>
                <option value="DF" ${data.state === 'DF' ? 'selected' : ''}>DF - Distrito Federal</option>
                <option value="SP" ${data.state === 'SP' ? 'selected' : ''}>SP - São Paulo</option>
                <option value="RJ" ${data.state === 'RJ' ? 'selected' : ''}>RJ - Rio de Janeiro</option>
                <option value="BA" ${data.state === 'BA' ? 'selected' : ''}>BA - Bahia</option>
                <option value="OUTRO" ${data.state === 'OUTRO' ? 'selected' : ''}>Outro Estado</option>
              </select>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
            <div class="form-group">
              <label class="form-label" for="tp-city">Cidade onde mora *</label>
              <input id="tp-city" name="city" type="text" class="form-control" placeholder="Ex: Parauapebas, Canaã, Marabá, BH..." value="${escAttr(data.city)}" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="tp-linkedin">LinkedIn ou Portfólio (opcional)</label>
              <input id="tp-linkedin" name="linkedin" type="url" class="form-control" placeholder="https://linkedin.com/in/seuperfil" value="${escAttr(data.linkedin)}" />
            </div>
          </div>

          ${
            !data.is_authenticated
              ? `
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; background: rgba(0,91,58,0.04); border: 1px solid rgba(0,91,58,0.12); padding: 1rem; border-radius: var(--ael-radius-md); margin-top: 0.5rem;">
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="tp-password" style="font-weight: 700; color: var(--ael-green-dark);">
                Criar Senha de Acesso *
              </label>
              <input
                id="tp-password"
                name="password"
                type="password"
                class="form-control"
                placeholder="Mínimo 8 caracteres"
                value="${escAttr(data.password || '')}"
                minlength="8"
                required
              />
              <div class="form-hint">Para acessar o Portal do Candidato com segurança.</div>
            </div>
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="tp-password-confirm" style="font-weight: 700; color: var(--ael-green-dark);">
                Confirmar Senha *
              </label>
              <input
                id="tp-password-confirm"
                name="password_confirm"
                type="password"
                class="form-control"
                placeholder="Repita sua senha"
                value="${escAttr(data.password_confirm || '')}"
                minlength="8"
                required
              />
            </div>
          </div>
          `
              : ''
          }
        `

      case 2:
        return `
          <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink); margin-bottom: 1.5rem;">
            2. Interesse Profissional & Disponibilidade
          </h3>

          ${renderInterestAreaPicker({ id: 'tp-interest-area', options: interestAreas, selected: parseList(data.interest_area) })}

          ${renderCnhPicker({ id: 'tp-cnh', selected: parseList(data.driver_license) })}

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
            <div class="form-group">
              <label class="form-label" for="tp-desired-role">Cargo ou Função Desejada *</label>
              <input id="tp-desired-role" name="desired_role" type="text" class="form-control" placeholder="Ex: Engenheiro de Produção, Auxiliar de Obras..." value="${escAttr(data.desired_role)}" required />
            </div>

            <div class="form-group">
              <label class="form-label" for="tp-travel">Disponibilidade para Viagens</label>
              <select id="tp-travel" name="travel_availability" class="form-control">
                <option value="Total (Qualquer região)" ${data.travel_availability.includes('Total') ? 'selected' : ''}>Total (Disponível para qualquer região)</option>
                <option value="Parcial (Viagens curtas)" ${data.travel_availability.includes('Parcial') ? 'selected' : ''}>Parcial (Viagens eventuais e curtas)</option>
                <option value="Apenas na região atual" ${data.travel_availability.includes('região atual') ? 'selected' : ''}>Apenas na minha região atual</option>
                <option value="Não disponível" ${data.travel_availability.includes('Não') ? 'selected' : ''}>Não disponível para viagens</option>
              </select>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
            <div class="form-group">
              <label class="form-label" for="tp-desired-pay">Pretensão Salarial (opcional)</label>
              <input id="tp-desired-pay" name="desired_pay" type="text" class="form-control" placeholder="Ex: R$ 3.500,00 ou A combinar" value="${escAttr(data.desired_pay)}" />
            </div>

            <div class="form-group" style="display: flex; flex-direction: column; justify-content: center;">
              <label class="form-label" style="margin-bottom: 0.5rem;">Disponibilidade para Mudança?</label>
              <label style="display: flex; align-items: center; gap: 0.5rem; font-size: 0.875rem; color: var(--ael-ink); cursor: pointer;">
                <input type="checkbox" id="tp-relocate" ${data.can_relocate === '1' ? 'checked' : ''} style="width: 18px; height: 18px; accent-color: var(--ael-green-base);" />
                <span>Sim, tenho disponibilidade para mudar de cidade/estado</span>
              </label>
            </div>
          </div>
        `

      case 3:
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem;">
            <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink); margin: 0;">
              3. Formação Acadêmica & Cursos
            </h3>
            <button type="button" class="btn btn-sm btn-outline" id="add-education-btn" style="gap: 0.375rem; font-weight: 600;">
              <span>+ Adicionar Outra Formação</span>
            </button>
          </div>

          <div id="educations-container" style="display: flex; flex-direction: column; gap: 1.25rem;">
            ${data.educations
              .map(
                (edu, idx) => `
              <div class="edu-card" data-idx="${idx}" style="
                background: #ffffff;
                border: 1.5px solid var(--ael-line);
                border-radius: var(--ael-radius-lg);
                padding: 1.25rem;
                position: relative;
              ">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem;">
                  <span style="font-size: 0.8125rem; font-weight: 700; color: var(--ael-green-base);">
                    Formação #${idx + 1}
                  </span>
                  ${
                    data.educations.length > 1
                      ? `
                    <button type="button" class="btn-icon danger remove-edu-btn" data-idx="${idx}" title="Remover formação" style="width: 28px; height: 28px;">
                      ✕
                    </button>
                  `
                      : ''
                  }
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
                  <div class="form-group">
                    <label class="form-label">Nível de Escolaridade *</label>
                    <select class="form-control edu-level" data-testid="edu-level-${idx}" required>
                      ${educationOptionsHtml(edu.level)}
                    </select>
                  </div>

                  <div class="form-group">
                    <label class="form-label edu-course-label">${courseLabel(edu.level)}</label>
                    <input type="text" class="form-control edu-course" placeholder="Ex: Engenharia Civil, Mineração, Administração..." value="${escAttr(edu.course)}" ${educationRequiresCourse(edu.level) ? 'required' : ''} />
                  </div>
                </div>

                <div style="display: grid; grid-template-columns: 1.4fr 1fr; gap: 1rem; margin-bottom: 0;">
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label">Instituição de Ensino / Faculdade</label>
                    <input type="text" class="form-control edu-institution" placeholder="Ex: SENAI, IFPA, UFPA, PUC, Estácio..." value="${escAttr(edu.institution)}" />
                  </div>
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label">Ano de Conclusão / Previsão (opcional) 📅</label>
                    <input type="month" class="form-control edu-year" value="${escAttr(normalizeMonthForInput(edu.year))}" />
                  </div>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        `

      case 4:
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem;">
            <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink); margin: 0;">
              4. Experiência Profissional & Resumo <span style="font-weight: 500; color: var(--ael-muted); font-size: 0.875rem;">(opcional)</span>
            </h3>
            <button type="button" class="btn btn-sm btn-outline" id="add-experience-btn" style="gap: 0.375rem; font-weight: 600;${data.no_experience ? ' display: none;' : ''}">
              <span>+ Adicionar ${data.experiences.length ? 'Outra ' : ''}Experiência</span>
            </button>
          </div>
          <p class="form-hint" style="margin: -0.75rem 0 1.25rem;">
            Nenhum campo desta etapa é obrigatório. Se estiver buscando o primeiro emprego, você pode avançar sem preencher nada.
          </p>

          <!-- RESUMO PROFISSIONAL -->
          <div class="form-group" style="background: rgba(0, 91, 58, 0.04); border: 1px solid rgba(0, 91, 58, 0.15); border-radius: var(--ael-radius-lg); padding: 1.25rem; margin-bottom: 1.5rem;">
            <label class="form-label" for="tp-notes" style="font-weight: 700; color: var(--ael-green-dark);">
              Resumo Profissional / Apresentação (opcional)
            </label>
            <textarea id="tp-notes" name="notes" rows="3" class="form-control" placeholder="Conte um pouco sobre você: sua trajetória, cursos, pontos fortes e o tipo de trabalho que procura. Se busca o primeiro emprego, fale dos seus objetivos e da sua disponibilidade..." style="resize: vertical; font-family: inherit; line-height: 1.6;">${escHtml(data.notes)}</textarea>
            <div class="form-hint">Opcional. Se preencher, este texto é o primeiro que os recrutadores da A&L leem — vale também para quem busca o primeiro emprego.</div>
          </div>

          <!-- PRIMEIRO EMPREGO (opcional, não é exigido para avançar) -->
          <div class="form-group" style="display: flex; align-items: flex-start; gap: 0.625rem; padding: 0.875rem 1rem; border: 1px solid var(--ael-line); border-radius: var(--ael-radius-md); margin-bottom: 1.25rem;">
            <input type="checkbox" id="tp-no-experience" data-testid="no-experience" ${data.no_experience ? 'checked' : ''} style="width: 18px; height: 18px; margin-top: 2px; accent-color: var(--ael-green-base); cursor: pointer; flex-shrink: 0;" />
            <label for="tp-no-experience" style="font-size: 0.875rem; color: var(--ael-ink); font-weight: 600; cursor: pointer; line-height: 1.4;">
              Não possuo experiência profissional / Busco meu primeiro emprego
              <span style="display: block; font-weight: 400; color: var(--ael-muted); font-size: 0.8125rem;">Opcional. Marque se ainda não trabalhou com carteira assinada, como autônomo ou em estágio.</span>
            </label>
          </div>

          <!-- LISTA DE EXPERIÊNCIAS -->
          <div id="experiences-section" ${data.no_experience ? 'hidden' : ''}>
          <p class="form-hint" style="margin: 0 0 0.75rem;">Se adicionar uma experiência, informe pelo menos o cargo e a empresa. Cartões deixados em branco são ignorados.</p>
          ${
            data.experiences.length
              ? ''
              : '<div class="exp-empty" style="font-size: 0.875rem; color: var(--ael-muted); padding: 1rem; border: 1px dashed var(--ael-line); border-radius: var(--ael-radius-md); text-align: center;">Nenhuma experiência adicionada. Use “+ Adicionar Experiência” se quiser informar uma.</div>'
          }
          <div id="experiences-container" style="display: flex; flex-direction: column; gap: 1.25rem;">
            ${data.experiences
              .map((exp, idx) => {
                const expDates = parsePeriodForInputs(exp.period, exp)
                return `
              <div class="exp-card" data-idx="${idx}" style="
                background: #ffffff;
                border: 1.5px solid var(--ael-line);
                border-radius: var(--ael-radius-lg);
                padding: 1.25rem;
                position: relative;
              ">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem;">
                  <span style="font-size: 0.8125rem; font-weight: 700; color: var(--ael-green-base);">
                    Experiência #${idx + 1} ${idx === 0 ? '(Mais Recente)' : ''}
                  </span>
                  <button type="button" class="btn-icon danger remove-exp-btn" data-idx="${idx}" title="Remover experiência" aria-label="Remover experiência #${idx + 1}" style="width: 28px; height: 28px;">
                    ✕
                  </button>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
                  <div class="form-group">
                    <label class="form-label">Cargo / Função</label>
                    <input type="text" class="form-control exp-role" maxlength="150" placeholder="Ex: Encarregado de Terraplenagem, Analista Jr..." value="${escAttr(exp.role)}" />
                  </div>
                  <div class="form-group">
                    <label class="form-label">Empresa / Construtora</label>
                    <input type="text" class="form-control exp-company" maxlength="128" placeholder="Ex: Nome da construtora ou empresa" value="${escAttr(exp.company)}" />
                  </div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-bottom: 0.75rem;">
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label">Mês/Ano de Início 📅</label>
                    <input type="month" class="form-control exp-start" value="${escAttr(expDates.start_date)}" />
                  </div>
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label">Mês/Ano de Saída 📅</label>
                    <input
                      type="month"
                      class="form-control exp-end"
                      value="${escAttr(expDates.end_date)}"
                      ${expDates.is_current ? 'disabled style="opacity:0.5;background:var(--ael-line);"' : ''}
                    />
                  </div>
                </div>

                <div style="margin-bottom: 1rem; display: flex; align-items: center; gap: 0.5rem;">
                  <input
                    type="checkbox"
                    class="exp-current-cb"
                    id="tp-exp-curr-${idx}"
                    ${expDates.is_current ? 'checked' : ''}
                    style="width: 16px; height: 16px; accent-color: var(--ael-green-base); cursor: pointer;"
                  />
                  <label for="tp-exp-curr-${idx}" style="font-size: 0.8125rem; color: var(--ael-ink); font-weight: 600; cursor: pointer;">
                    Trabalho atualmente nesta empresa (Emprego Atual)
                  </label>
                </div>

                <div class="form-group" style="margin-bottom: 0;">
                  <label class="form-label">Principais Atividades & Responsabilidades</label>
                  <textarea rows="2" class="form-control exp-activities" placeholder="Descreva brevemente as rotinas, equipamentos ou equipes sob sua responsabilidade..." style="resize: vertical; font-family: inherit;">${escHtml(exp.activities)}</textarea>
                </div>
              </div>
            `
              })
              .join('')}
          </div>
          </div>
        `

      case 5:
        return `
          <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink); margin-bottom: 0.5rem;">
            5. Competências Técnicas & Habilidades
          </h3>
          <p style="font-size: 0.875rem; color: var(--ael-muted); margin-bottom: 1.5rem;">
            Clique nas competências que você domina para adicioná-las com 1 clique ao seu perfil.
          </p>

          <div style="display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.5rem;" id="skills-cloud">
            ${SUGGESTED_SKILLS.map((skill) => {
              const isSelected = data.key_skills.includes(skill)
              return `
                <button
                  type="button"
                  class="skill-pill-btn ${isSelected ? 'selected' : ''}"
                  data-skill="${escAttr(skill)}"
                  style="
                    padding: 0.4rem 0.875rem;
                    border-radius: 999px;
                    font-size: 0.8125rem;
                    font-weight: 600;
                    border: 1.5px solid ${isSelected ? 'var(--ael-green-base)' : 'var(--ael-line)'};
                    background: ${isSelected ? 'rgba(0, 91, 58, 0.12)' : '#ffffff'};
                    color: ${isSelected ? 'var(--ael-green-dark)' : 'var(--ael-ink)'};
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 0.375rem;
                    transition: all 0.15s ease;
                  "
                >
                  <span>${isSelected ? '✓' : '+'}</span>
                  <span>${escHtml(skill)}</span>
                </button>
              `
            }).join('')}
          </div>

          <div class="form-group" style="margin-bottom: 0;">
            <label class="form-label" for="tp-other-skills">Outras Competências / Softwares / Normas (separadas por vírgula)</label>
            <input
              id="tp-other-skills"
              type="text"
              class="form-control"
              placeholder="Ex: Primavera P6, Cursos específicos, Máquinas pesadas..."
              value="${escAttr(data.key_skills.filter((s) => !SUGGESTED_SKILLS.includes(s)).join(', '))}"
            />
          </div>
        `

      case 6:
        return `
          <h3 style="font-size: 1.125rem; font-weight: 700; color: var(--ael-ink); margin-bottom: 1.5rem;">
            6. Revisão do Perfil & Finalização
          </h3>

          <!-- CARD RESUMO -->
          <div style="
            background: rgba(0, 91, 58, 0.04);
            border: 1px solid rgba(0, 91, 58, 0.15);
            border-radius: var(--ael-radius-lg);
            padding: 1.5rem;
            margin-bottom: 1.5rem;
          ">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 1rem;">
              <div>
                <div style="font-weight: 800; color: var(--ael-ink); font-size: 1.125rem;">${escHtml(data.first_name)} ${escHtml(data.last_name)}</div>
                <div style="font-size: 0.8125rem; color: var(--ael-muted); margin-top: 0.15rem;">
                  ${escHtml(data.email)} · ${escHtml(data.phone)} · ${escHtml(data.city)} - ${escHtml(data.state)}
                </div>
              </div>
            </div>

            <div style="font-size: 0.8125rem; border-top: 1px solid rgba(0,91,58,0.1); padding-top: 0.75rem; margin-bottom: 0.75rem;">
              <strong>Áreas de Interesse:</strong> ${escHtml(data.interest_area || 'Geral')}<br>
              <strong>Cargo Desejado:</strong> ${escHtml(data.desired_role || 'Não informado')}<br>
              <strong>Disponibilidade:</strong> Viagens: ${escHtml(data.travel_availability)} · Mudança: ${data.can_relocate === '1' ? 'Sim' : 'Não'} · CNH: ${escHtml(data.driver_license)}
            </div>

            <div style="font-size: 0.8125rem; border-top: 1px solid rgba(0,91,58,0.1); padding-top: 0.75rem; margin-bottom: 0.75rem;">
              <strong>Formações (${data.educations.length}):</strong>
              <ul style="margin: 0.25rem 0 0 1rem; padding: 0;">
                ${data.educations.map((e) => `<li>${escHtml(describeEducationLevel(e.level))}${e.course?.trim() ? ` em ${escHtml(e.course)}` : ''} (${escHtml(e.institution || 'Instituição não informada')})</li>`).join('')}
              </ul>
            </div>

            <div style="font-size: 0.8125rem; border-top: 1px solid rgba(0,91,58,0.1); padding-top: 0.75rem; margin-bottom: 0.75rem;">
              ${(() => {
                // Só o que o candidato informou: cartões vazios não aparecem como experiência
                const filled = data.no_experience ? [] : data.experiences.filter((e) => !isBlankExperience(e))
                if (data.no_experience) {
                  return '<strong>Experiência profissional:</strong> Sem experiência profissional (busco meu primeiro emprego)'
                }
                if (!filled.length) return '<strong>Experiência profissional:</strong> Não informada'
                return `<strong>Experiências (${filled.length}):</strong>
              <ul style="margin: 0.25rem 0 0 1rem; padding: 0;">
                ${filled.map((e) => `<li>${escHtml(e.role || 'Cargo não informado')}${e.company ? ` na empresa ${escHtml(e.company)}` : ''} ${e.period ? `(${escHtml(e.period)})` : ''}</li>`).join('')}
              </ul>`
              })()}
            </div>

            <div style="font-size: 0.8125rem; border-top: 1px solid rgba(0,91,58,0.1); padding-top: 0.75rem; margin-bottom: 0.75rem;">
              <strong>Resumo profissional:</strong> ${data.notes?.trim() ? escHtml(data.notes.trim()) : 'Não informado'}
            </div>

            ${
              data.key_skills.length
                ? `
              <div style="margin-top: 0.75rem; font-size: 0.75rem; border-top: 1px solid rgba(0,91,58,0.1); padding-top: 0.75rem;">
                <strong>Competências:</strong> ${escHtml(data.key_skills.join(', '))}
              </div>
            `
                : ''
            }
          </div>

          <!-- UPLOAD OPCIONAL DE CURRÍCULO -->
          <div class="form-group">
            <label class="form-label" for="tp-resume">
              Deseja anexar seu Currículo em PDF? <span style="font-weight: 400; color: var(--ael-muted);">(Opcional)</span>
            </label>
            <input id="tp-resume" name="resume" type="file" class="form-control" accept=".pdf,.doc,.docx" />
            <div class="form-hint">Formatos aceitos: PDF, DOC ou DOCX (máx 5MB). Se preferir, não precisa anexar arquivo.</div>
          </div>

          <!-- CONSENTIMENTO LGPD -->
          <div style="
            background: #ffffff;
            border: 1.5px solid var(--ael-line);
            border-radius: var(--ael-radius-lg);
            padding: 1.25rem;
            margin-top: 1.5rem;
          ">
            <label style="display: flex; gap: 0.75rem; align-items: flex-start; cursor: pointer;">
              <input
                type="checkbox"
                id="tp-consent"
                ${data.consent_lgpd ? 'checked' : ''}
                style="width: 20px; height: 20px; accent-color: var(--ael-green-base); margin-top: 2px;"
                required
              />
              <span style="font-size: 0.8125rem; color: var(--ael-text); line-height: 1.5;">
                <strong style="color: var(--ael-ink);">Termo de Consentimento para Banco de Talentos e Processos Seletivos:</strong><br>
                Autorizo expressamente a <strong>A&L Engenharia</strong> a armazenar e utilizar meus dados pessoais e profissionais fornecidos neste cadastro para fins exclusivos de processos seletivos, triagem de vagas e contato de oportunidades futuras, em estrita conformidade com a LGPD (Lei Geral de Proteção de Dados - Lei nº 13.709/2018). Consulte a <a href="#/privacidade" target="_blank" style="color: var(--ael-green-base); font-weight: 600;">Política de Privacidade</a> completa.
              </span>
            </label>
          </div>
        `
      default:
        return ''
    }
  }

  function saveCurrentStepData() {
    switch (currentStep) {
      case 1:
        formData.first_name = document.getElementById('tp-first-name')?.value || ''
        formData.last_name = document.getElementById('tp-last-name')?.value || ''
        formData.email = document.getElementById('tp-email')?.value || ''
        formData.phone = document.getElementById('tp-phone')?.value || ''
        formData.city = document.getElementById('tp-city')?.value || ''
        formData.state = document.getElementById('tp-state')?.value || 'PA'
        formData.linkedin = document.getElementById('tp-linkedin')?.value || ''
        formData.password = document.getElementById('tp-password')?.value || ''
        formData.password_confirm = document.getElementById('tp-password-confirm')?.value || ''
        break

      case 2:
        formData.interest_area = serializeList(getCategoryPickerValues('tp-interest-area'))
        formData.desired_role = document.getElementById('tp-desired-role')?.value || ''
        formData.travel_availability = document.getElementById('tp-travel')?.value || ''
        formData.driver_license = serializeList(getCategoryPickerValues('tp-cnh'))
        formData.desired_pay = document.getElementById('tp-desired-pay')?.value || ''
        formData.can_relocate = document.getElementById('tp-relocate')?.checked ? '1' : '0'
        break

      case 3: {
        const eduCards = document.querySelectorAll('.edu-card')
        formData.educations = Array.from(eduCards).map((card) => {
          const rawYear = card.querySelector('.edu-year')?.value || ''
          const level = card.querySelector('.edu-level')?.value || ''
          const previous = formData.educations[Number(card.dataset.idx)] || {}
          return {
            level,
            course: card.querySelector('.edu-course')?.value || '',
            institution: card.querySelector('.edu-institution')?.value || '',
            year: formatMonthForDisplay(rawYear) || rawYear,
            status: educationStatusFor(level, previous.status),
          }
        })
        if (!formData.educations.length) {
          formData.educations = [emptyEducation()]
        }
        break
      }

      case 4: {
        formData.notes = document.getElementById('tp-notes')?.value || ''
        formData.no_experience = Boolean(document.getElementById('tp-no-experience')?.checked)
        const expCards = document.querySelectorAll('.exp-card')
        const previousExperiences = formData.experiences
        formData.experiences = Array.from(expCards).map((card) => {
          const role = card.querySelector('.exp-role')?.value || ''
          const company = card.querySelector('.exp-company')?.value || ''
          const activities = card.querySelector('.exp-activities')?.value || ''
          const dates = keepSavedDates(previousExperiences[Number(card.dataset.idx)], {
            start_date: card.querySelector('.exp-start')?.value || '',
            end_date: card.querySelector('.exp-end')?.value || '',
            is_current: card.querySelector('.exp-current-cb')?.checked || false,
          })
          return { role, company, ...dates, activities }
        })
        break
      }

      case 5: {
        const otherSkills = document.getElementById('tp-other-skills')?.value || ''
        const otherList = otherSkills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        const selectedPills = Array.from(document.querySelectorAll('.skill-pill-btn.selected')).map(
          (b) => b.dataset.skill
        )
        formData.key_skills = Array.from(new Set([...selectedPills, ...otherList]))
        break
      }

      case 6: {
        formData.consent_lgpd = document.getElementById('tp-consent')?.checked || false
        const fileInput = document.getElementById('tp-resume')
        if (fileInput?.files?.[0]) {
          formData.resume = fileInput.files[0]
        }
        break
      }
    }
  }

  // Uma consulta por e-mail: blur, change e a validação da etapa reaproveitam a mesma resposta
  // (a rota de consulta tem limite de requisições por IP)
  const lookupCache = new Map()
  function cachedLookup(email) {
    if (!lookupCache.has(email)) {
      const p = lookupCandidate(email).catch((err) => {
        lookupCache.delete(email)
        throw err
      })
      lookupCache.set(email, p)
    }
    return lookupCache.get(email)
  }

  async function validateStep(step) {
    saveCurrentStepData()
    switch (step) {
      case 1:
        if (!formData.first_name.trim() || !formData.last_name.trim()) {
          showToast({ title: 'Atenção', message: 'Preencha seu nome e sobrenome.', type: 'error' })
          return false
        }
        if (!formData.email.trim() || !formData.email.includes('@')) {
          showToast({ title: 'Atenção', message: 'Informe um e-mail válido.', type: 'error' })
          return false
        }
        if (!formData.phone.trim()) {
          showToast({ title: 'Atenção', message: 'Informe seu WhatsApp / Telefone com DDD.', type: 'error' })
          return false
        }
        if (!formData.city.trim()) {
          showToast({ title: 'Atenção', message: 'Informe sua cidade.', type: 'error' })
          return false
        }

        // Validação se o e-mail já existe para candidato anônimo
        if (!formData.is_authenticated) {
          try {
            const check = await cachedLookup(formData.email.trim().toLowerCase())
            if (check?.exists) {
              const emailFeedback = document.getElementById('tp-email-feedback')
              if (emailFeedback) {
                emailFeedback.style.display = 'block'
                emailFeedback.innerHTML = `
                  <div style="background: rgba(220, 38, 38, 0.08); border: 1.5px solid #dc2626; border-radius: var(--ael-radius-md); padding: 0.875rem 1.25rem; font-size: 0.875rem; color: #b91c1c; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; margin-top: 0.5rem;">
                    <div>
                      <strong>⚠️ Este e-mail já possui cadastro no Banco de Talentos.</strong><br>
                      <span style="font-size: 0.8125rem; color: var(--ael-muted);">Faça login para se candidatar às vagas ou atualizar seus dados.</span>
                    </div>
                    <a href="#/candidato" class="btn btn-sm btn-primary" style="padding: 0.4rem 1rem; font-size: 0.8125rem; font-weight: 700;">👤 Fazer Login</a>
                  </div>
                `
              }
              showToast({
                title: 'E-mail Já Cadastrado',
                message: 'Este e-mail já está cadastrado em nosso sistema. Faça login para continuar.',
                type: 'error',
              })
              document.getElementById('tp-email')?.focus()
              return false
            }
          } catch (e) {
            console.warn('Erro ao checar e-mail:', e)
          }

          if (!formData.password || formData.password.length < 8) {
            showToast({
              title: 'Senha Obrigatória',
              message: 'Crie uma senha com no mínimo 8 caracteres para seu perfil.',
              type: 'error',
            })
            return false
          }
          if (formData.password !== formData.password_confirm) {
            showToast({
              title: 'Senhas Diferentes',
              message: 'A confirmação de senha não coincide com a senha criada.',
              type: 'error',
            })
            return false
          }
        }
        return true

      case 2:
        if (!formData.interest_area) {
          const message = 'Selecione pelo menos uma área de interesse.'
          setCategoryPickerError('tp-interest-area', message)
          showToast({ title: 'Atenção', message, type: 'error' })
          return false
        }
        if (!formData.desired_role.trim()) {
          showToast({ title: 'Atenção', message: 'Informe o cargo ou função que busca.', type: 'error' })
          return false
        }
        return true

      case 3: {
        const message = educationStepError(formData.educations)
        if (message) {
          showToast({ title: 'Atenção', message, type: 'error' })
          return false
        }
        return true
      }

      case 4: {
        // Resumo e experiência são opcionais: só uma experiência começada precisa estar coerente
        if (formData.no_experience) return true
        const message = experienceValidationError(formData.experiences, { saved: savedExperiences })
        if (message) {
          showToast({ title: 'Atenção', message, type: 'error' })
          return false
        }
        return true
      }

      case 5:
        return true

      case 6: {
        const resumeError = validateResumeFile(formData.resume, formData.photo)
        if (resumeError) {
          showToast({ title: 'Currículo inválido', message: resumeError, type: 'error', duration: 7000 })
          return false
        }
        if (!formData.consent_lgpd) {
          showToast({
            title: 'Consentimento Obrigatório',
            message: 'Você precisa aceitar o termo de consentimento para finalizar.',
            type: 'error',
          })
          return false
        }
        return true
      }
    }
    return true
  }

  function bindEvents() {
    // Seletores de áreas de interesse e CNH (Step 2)
    bindCategoryPicker('tp-interest-area')
    bindCategoryPicker('tp-cnh')

    // Validação de E-mail Existente em Tempo Real (Step 1)
    const emailInput = document.getElementById('tp-email')
    const emailFeedback = document.getElementById('tp-email-feedback')

    async function checkEmailExists() {
      if (formData.is_authenticated) return
      const val = emailInput?.value?.trim().toLowerCase()
      if (!val || !val.includes('@') || val.length < 5) {
        if (emailFeedback) {
          emailFeedback.style.display = 'none'
          emailFeedback.innerHTML = ''
        }
        return
      }

      try {
        const check = await cachedLookup(val)
        if (check?.exists) {
          if (emailFeedback) {
            emailFeedback.style.display = 'block'
            emailFeedback.innerHTML = `
              <div style="background: rgba(220, 38, 38, 0.08); border: 1.5px solid #dc2626; border-radius: var(--ael-radius-md); padding: 0.875rem 1.25rem; font-size: 0.875rem; color: #b91c1c; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; margin-top: 0.5rem;">
                <div>
                  <strong>⚠️ Este e-mail já possui cadastro no Banco de Talentos.</strong><br>
                  <span style="font-size: 0.8125rem; color: var(--ael-muted);">Faça login para se candidatar às vagas ou atualizar seus dados.</span>
                </div>
                <a href="#/candidato" class="btn btn-sm btn-primary" style="padding: 0.4rem 1rem; font-size: 0.8125rem; font-weight: 700;">👤 Fazer Login</a>
              </div>
            `
          }
        } else {
          if (emailFeedback) {
            emailFeedback.style.display = 'none'
            emailFeedback.innerHTML = ''
          }
        }
      } catch (_) {}
    }

    emailInput?.addEventListener('blur', checkEmailExists)
    emailInput?.addEventListener('change', checkEmailExists)

    // Nível de escolaridade: curso obrigatório só para técnico, superior e pós
    document.querySelectorAll('.edu-card .edu-level').forEach((select) => {
      select.addEventListener('change', () => {
        const card = select.closest('.edu-card')
        const label = card?.querySelector('.edu-course-label')
        const course = card?.querySelector('.edu-course')
        if (label) label.textContent = courseLabel(select.value)
        if (course) course.required = educationRequiresCourse(select.value)
      })
    })

    // Adicionar / Remover Formações
    document.getElementById('add-education-btn')?.addEventListener('click', () => {
      saveCurrentStepData()
      formData.educations.push(emptyEducation())
      render()
    })

    document.querySelectorAll('.remove-edu-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.idx)
        saveCurrentStepData()
        formData.educations.splice(idx, 1)
        render()
      })
    })

    // Upload e Preview de Foto de Perfil
    document.getElementById('tp-photo-input')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0]
      if (file) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
          showToast({
            title: 'Formato Inválido',
            message: 'Envie uma imagem em formato JPG, PNG ou WEBP.',
            type: 'error',
          })
          return
        }
        if (file.size > 5 * 1024 * 1024) {
          showToast({
            title: 'Arquivo Muito Grande',
            message: 'A foto deve ter no máximo 5MB.',
            type: 'error',
          })
          return
        }
        formData.photo = file
        const reader = new FileReader()
        reader.onload = (ev) => {
          formData.photo_preview_url = ev.target.result
          const wrap = document.getElementById('tp-photo-preview-wrap')
          if (wrap) {
            wrap.innerHTML = `<img src="${ev.target.result}" alt="Foto" style="width: 100%; height: 100%; object-fit: cover;" />`
          }
        }
        reader.readAsDataURL(file)
      }
    })

    // Adicionar / Remover Experiências
    document.getElementById('add-experience-btn')?.addEventListener('click', () => {
      saveCurrentStepData()
      formData.experiences.push(emptyExperience())
      render()
    })

    // Primeiro emprego: esconde (sem apagar) os cartões de experiência
    document.getElementById('tp-no-experience')?.addEventListener('change', () => {
      saveCurrentStepData()
      render()
    })

    document.querySelectorAll('.remove-exp-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.idx)
        saveCurrentStepData()
        formData.experiences.splice(idx, 1)
        render()
      })
    })

    // Volta ao topo da nova etapa. Rolagem instantânea no quadro seguinte: uma rolagem suave
    // ainda em andamento (html { scroll-behavior: smooth }) fazia o Firefox parar no fim da página
    function scrollToStepTop() {
      requestAnimationFrame(() => {
        try {
          window.scrollTo({ top: 0, behavior: 'instant' })
        } catch {
          // Navegadores antigos que não reconhecem 'instant'
          window.scrollTo(0, 0)
        }
      })
    }

    // Voltar
    document.getElementById('prev-step-btn')?.addEventListener('click', () => {
      saveCurrentStepData()
      if (currentStep > 1) {
        currentStep--
        render()
        scrollToStepTop()
      }
    })

    // Avançar
    document.getElementById('next-step-btn')?.addEventListener('click', async () => {
      const nextBtn = document.getElementById('next-step-btn')
      if (nextBtn) nextBtn.disabled = true
      try {
        const isValid = await validateStep(currentStep)
        if (isValid) {
          if (currentStep < totalSteps) {
            currentStep++
            render()
            scrollToStepTop()
          }
        }
      } finally {
        if (nextBtn) nextBtn.disabled = false
      }
    })

    // Skills pills toggle
    document.querySelectorAll('.skill-pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.classList.toggle('selected')
        const isSelected = btn.classList.contains('selected')
        btn.style.borderColor = isSelected ? 'var(--ael-green-base)' : 'var(--ael-line)'
        btn.style.background = isSelected ? 'rgba(0, 91, 58, 0.12)' : '#ffffff'
        btn.style.color = isSelected ? 'var(--ael-green-dark)' : 'var(--ael-ink)'
        btn.querySelector('span:first-child').textContent = isSelected ? '✓' : '+'
      })
    })

    // Toggle de checkbox "Emprego Atual"
    document.querySelectorAll('.exp-current-cb').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        const card = e.target.closest('.exp-card')
        const endInput = card?.querySelector('.exp-end')
        if (endInput) {
          endInput.disabled = e.target.checked
          if (e.target.checked) {
            endInput.value = ''
            endInput.style.opacity = '0.5'
            endInput.style.background = 'var(--ael-line)'
          } else {
            endInput.style.opacity = '1'
            endInput.style.background = ''
          }
        }
      })
    })

    // Submit final com proteção contra clique duplo e resiliência
    let isSubmitting = false
    document.getElementById('talent-pool-form')?.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (isSubmitting) return
      if (profileLoadFailed) {
        showToast({
          title: 'Perfil não carregado',
          message:
            'Não foi possível carregar seu perfil agora. Recarregue a página e tente de novo para não perder seus dados salvos.',
          type: 'error',
          duration: 8000,
        })
        return
      }
      isSubmitting = true

      const submitBtn = document.getElementById('submit-talent-btn')
      const origBtnContent = submitBtn?.innerHTML || ''
      const defaultText = targetJob ? 'Confirmar Candidatura & Salvar Perfil' : 'Concluir Cadastro no Banco de Talentos'

      if (submitBtn) {
        submitBtn.disabled = true
        submitBtn.innerHTML = `
          <span class="btn-spinner" style="display:inline-block;width:16px;height:16px;border:2.5px solid rgba(255,255,255,0.3);border-top-color:#ffffff;border-radius:50%;animation:spin 0.8s linear infinite;vertical-align:middle;margin-right:8px;"></span>
          <span>Enviando inscrição...</span>
        `
      }

      try {
        const isValid = await validateStep(6)
        if (!isValid) {
          isSubmitting = false
          if (submitBtn) {
            submitBtn.disabled = false
            submitBtn.innerHTML = origBtnContent || `<span>${defaultText}</span>`
          }
          return
        }

        const payload = new FormData()
        payload.append('first_name', formData.first_name)
        payload.append('last_name', formData.last_name)
        payload.append('email', formData.email)
        payload.append('phone', formData.phone)
        payload.append('city', formData.city)
        payload.append('state', formData.state)
        payload.append('linkedin', formData.linkedin)
        payload.append('address', formData.address || '')
        payload.append('interest_area', formData.interest_area)
        payload.append('desired_role', formData.desired_role)
        payload.append('travel_availability', formData.travel_availability)
        payload.append('driver_license', formData.driver_license)
        payload.append('desired_pay', formData.desired_pay)
        payload.append('can_relocate', formData.can_relocate)
        payload.append('educations', JSON.stringify(formData.educations))
        // Nunca envia cartões vazios; com "primeiro emprego" marcado, a lista vai vazia
        payload.append(
          'experiences',
          JSON.stringify(formData.no_experience ? [] : sanitizeExperiences(formData.experiences))
        )
        payload.append('no_experience', formData.no_experience ? '1' : '0')
        payload.append('notes', formData.notes)
        payload.append('key_skills', (formData.key_skills || []).join(', '))
        payload.append('consent_lgpd', 'true')
        payload.append('job_id', jobId || targetJob?.joborder_id || '')

        if (formData.password && !loggedInCandidate) {
          payload.append('password', formData.password)
        }

        if (formData.photo) {
          payload.append('photo', formData.photo)
        }

        if (formData.resume) {
          payload.append('resume', formData.resume)
        }

        const res = await registerTalentPool(payload)
        if (res.token) {
          setCandidateAuth(res.token, {
            candidate_id: res.candidate_id,
            email: formData.email,
            name: `${formData.first_name} ${formData.last_name}`,
          })
        }
        renderSuccessScreen(formData.first_name, res.isNew, res.job_title, res.job_unavailable)
      } catch (err) {
        showToast({ title: 'Atenção', message: err.message, type: 'error', duration: 7000 })
        isSubmitting = false
        if (submitBtn) {
          submitBtn.disabled = false
          submitBtn.innerHTML = origBtnContent || `<span>${defaultText}</span>`
        }
      }
    })
  }

  function renderSuccessScreen(name, isNew, jobTitle, jobUnavailable = false) {
    appEl.innerHTML = `
      <div style="background: var(--ael-surface); min-height: calc(100vh - 80px); padding-block: 4rem 6rem; display: flex; align-items: center;">
        <div class="container" style="max-width: 620px; margin-inline: auto; text-align: center;">
          <div class="data-card" style="padding: 3.5rem 2rem;">
            <div style="
              width: 76px; height: 76px; border-radius: 50%;
              background: rgba(0, 230, 118, 0.15); color: var(--ael-green-dark);
              display: flex; align-items: center; justify-content: center;
              margin-inline: auto; margin-bottom: 1.5rem; font-size: 2.25rem; font-weight: 800;
            ">✓</div>

            <h2 style="font-size: 1.875rem; font-weight: 800; color: var(--ael-ink); margin-bottom: 0.75rem;">
              ${jobTitle ? 'Candidatura Enviada com Sucesso!' : isNew ? 'Perfil Cadastrado com Sucesso!' : 'Perfil Atualizado com Sucesso!'}
            </h2>

            <p style="color: var(--ael-text); font-size: 1rem; line-height: 1.6; margin-bottom: 2rem;">
              Olá, <strong>${escHtml(name)}</strong>!
              ${
                jobTitle
                  ? `Sua candidatura para a vaga <strong>"${escHtml(jobTitle)}"</strong> foi confirmada e seus dados estruturados foram salvos no Banco de Talentos da A&L Engenharia.`
                  : `Seu perfil profissional estruturado foi cadastrado no Banco de Talentos oficial da A&L Engenharia.`
              }
              Nossa equipe de RH entrará em contato diretamente com você via WhatsApp ou Telefone.
            </p>
            ${
              jobUnavailable
                ? `<div class="alert alert-warning" role="status" data-testid="job-unavailable-notice" style="margin-bottom: 2rem; padding: 1rem 1.25rem; border-radius: 12px; background: #FFF4E5; color: #7A4B00; text-align: left;">
                    A vaga escolhida não está mais aceitando candidaturas, por isso a candidatura não foi registrada. Seu perfil continua no Banco de Talentos e pode ser considerado em outras oportunidades.
                  </div>`
                : ''
            }

            <div style="display: flex; gap: 1rem; justify-content: center; flex-wrap: wrap;">
              <a href="#/candidato" class="btn btn-primary btn-lg">
                <span>Acessar Meu Painel de Candidato</span>
              </a>
              <a href="#/jobs" class="btn btn-outline btn-lg">
                <span>Ver Outras Vagas</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    `
  }

  render()
}

function normalizeMonthForInput(str) {
  if (!str) return ''
  const s = String(str).trim()
  // Pattern MM/YYYY (e.g. 12/2025)
  const mmyyyy = s.match(/^(\d{1,2})\/(\d{4})$/)
  if (mmyyyy) {
    const mm = mmyyyy[1].padStart(2, '0')
    const yyyy = mmyyyy[2]
    return `${yyyy}-${mm}`
  }
  // Pattern YYYY-MM
  if (/^\d{4}-\d{2}$/.test(s)) return s
  // Pattern YYYY (e.g. 2025)
  if (/^\d{4}$/.test(s)) return `${s}-12`
  return ''
}

function formatMonthForDisplay(str) {
  if (!str) return ''
  const s = String(str).trim()
  // Pattern YYYY-MM
  const yyyymm = s.match(/^(\d{4})-(\d{2})$/)
  if (yyyymm) {
    return `${yyyymm[2]}/${yyyymm[1]}`
  }
  return s
}

function parsePeriodForInputs(periodStr, expObj = {}) {
  if (expObj.start_date || expObj.end_date || expObj.is_current !== undefined) {
    return {
      start_date: normalizeMonthForInput(expObj.start_date),
      end_date: normalizeMonthForInput(expObj.end_date),
      is_current: Boolean(expObj.is_current || !expObj.end_date),
    }
  }

  const p = String(periodStr || '').trim()
  const isCurrent = /momento|atual|presente|hoje/i.test(p)

  // Extrai meses/anos do texto
  const months = p.match(/\b\d{1,2}\/\d{4}\b|\b\d{4}-\d{2}\b|\b\d{4}\b/g) || []
  const start_date = months[0] ? normalizeMonthForInput(months[0]) : ''
  const end_date = !isCurrent && months[1] ? normalizeMonthForInput(months[1]) : ''

  return {
    start_date,
    end_date,
    is_current: isCurrent || (!end_date && Boolean(start_date)),
  }
}

/**
 * Datas de uma experiência a partir dos campos do formulário. Se o candidato não mexeu nas
 * datas, mantém exatamente o que estava gravado (inclusive um período em texto livre de
 * cadastros antigos), sem inventar mês ou ano.
 */
function keepSavedDates(previous, inputs) {
  if (previous && typeof previous === 'object' && String(previous.period || '').trim()) {
    const shown = parsePeriodForInputs(previous.period, previous)
    if (
      shown.start_date === inputs.start_date &&
      shown.end_date === inputs.end_date &&
      shown.is_current === inputs.is_current
    ) {
      return {
        start_date: previous.start_date || '',
        end_date: previous.end_date || '',
        is_current: Boolean(previous.is_current),
        period: previous.period,
      }
    }
  }
  return { ...inputs, period: buildPeriodFromInputs(inputs.start_date, inputs.end_date, inputs.is_current) }
}

function buildPeriodFromInputs(startMonth, endMonth, isCurrent) {
  const startFmt = formatMonthForDisplay(startMonth)
  const endFmt = formatMonthForDisplay(endMonth)

  if (!startFmt && !endFmt) return ''
  if (isCurrent || !endFmt) {
    return startFmt ? `${startFmt} até o momento` : 'Até o momento'
  }
  return `${startFmt} a ${endFmt}`
}

function jobNotFoundState() {
  return `
    <div class="section">
      <div class="container">
        <div class="empty-state">
          <h3>Vaga não encontrada</h3>
          <p>Esta vaga pode ter sido encerrada ou removida.</p>
          <a href="#/" class="btn btn-primary">Ver outras vagas</a>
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
function escAttr(s) {
  return escHtml(s)
}
