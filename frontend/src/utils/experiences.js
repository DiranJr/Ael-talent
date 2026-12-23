/**
 * A&L Talent — Experiência profissional e primeiro emprego (regras únicas do sistema)
 *
 * Usada pelo cadastro no Banco de Talentos / candidatura às vagas, pela edição
 * do perfil do candidato, pelas telas e filtros do RH e pela API (server/).
 *
 * Experiência e resumo profissional são opcionais. Três situações diferentes:
 *  - o candidato informou experiências  → lista "Historico Profissional";
 *  - o candidato declarou não ter experiência (primeiro emprego) → campo
 *    "Tempo de Experiencia" = NO_EXPERIENCE_VALUE (opção já existente no
 *    dropdown do OpenCATS, ver scripts/001_seed_talent_pool_extra_fields.sql);
 *  - nada informado → "Não informada". Ausência nunca vira "sem experiência".
 *
 * Módulo puro (sem DOM).
 */

/** Texto gravado no campo extra "Tempo de Experiencia" quando o candidato declara não ter experiência */
export const NO_EXPERIENCE_VALUE = 'Sem experiência (Primeiro emprego)'
export const NO_EXPERIENCE_LABEL = 'Sem experiência profissional'
export const NOT_INFORMED_LABEL = 'Não informada'

export const MAX_EXPERIENCES = 20
// company: 128 = tamanho de candidate.current_employer no OpenCATS (recebe a empresa da 1ª experiência)
export const EXP_FIELD_MAX = { role: 150, company: 128, start_date: 20, end_date: 20, period: 80, activities: 2000 }

/** Valor do filtro do RH para candidatos sem nenhuma informação de experiência */
export const EXPERIENCE_FILTER_NOT_INFORMED = 'nao-informada'

/** Opções do filtro de experiência do RH (value = trecho procurado em "Tempo de Experiencia") */
export const EXPERIENCE_FILTER_OPTIONS = [
  { value: 'Sem experiência', label: 'Primeiro emprego (sem experiência)' },
  { value: 'Menos de 1 ano', label: 'Menos de 1 ano' },
  { value: '1 a 3 anos', label: '1 a 3 anos' },
  { value: '3 a 5 anos', label: '3 a 5 anos' },
  { value: '5 a 10 anos', label: '5 a 10 anos' },
  { value: 'Mais de 10 anos', label: 'Mais de 10 anos' },
  { value: EXPERIENCE_FILTER_NOT_INFORMED, label: 'Não informada' },
]

function normalize(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Verdadeiro quando o "Tempo de Experiencia" é a declaração de primeiro emprego (inclui grafias antigas) */
export function isNoExperienceDeclared(experienceTime) {
  return normalize(experienceTime).startsWith('sem experiencia')
}

/** Texto do "Tempo de Experiencia" para as telas: declaração, faixa informada ou "Não informada" */
export function describeExperienceTime(experienceTime) {
  if (isNoExperienceDeclared(experienceTime)) return NO_EXPERIENCE_LABEL
  const text = typeof experienceTime === 'string' ? experienceTime.trim() : ''
  return text || NOT_INFORMED_LABEL
}

/** Resumo de uma linha para a lista do RH */
export function describeCandidateExperience({ experience_years, experiences } = {}) {
  if (isNoExperienceDeclared(experience_years)) return NO_EXPERIENCE_LABEL
  const time = typeof experience_years === 'string' ? experience_years.trim() : ''
  if (time) return time
  const count = Array.isArray(experiences) ? experiences.filter((e) => !isBlankExperience(e)).length : 0
  if (count) return `${count} experiência${count > 1 ? 's' : ''} informada${count > 1 ? 's' : ''}`
  return NOT_INFORMED_LABEL
}

/** Período que só repete o "trabalho atual" marcado num cartão vazio não conta como informação */
function isPlaceholderPeriod(period) {
  const p = normalize(period)
  return !p || p === 'ate o momento'
}

/** Experiência sem nenhum dado digitado (cartão vazio do formulário) */
export function isBlankExperience(e) {
  if (!e || typeof e !== 'object') return true
  const has = (k) => typeof e[k] === 'string' && e[k].trim() !== ''
  return (
    !has('role') &&
    !has('company') &&
    !has('activities') &&
    !has('start_date') &&
    !has('end_date') &&
    isPlaceholderPeriod(e.period)
  )
}

/** Experiência vazia para um novo cartão do formulário */
export function emptyExperience() {
  return { role: '', company: '', start_date: '', end_date: '', is_current: false, period: '', activities: '' }
}

/**
 * Normaliza a lista de experiências recebida: só objetos, só textos, tamanho
 * limitado, no máximo MAX_EXPERIENCES. Cartões totalmente vazios são
 * descartados; nenhum dado é inventado (datas, cargo, empresa ou atividades).
 */
export function sanitizeExperiences(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
    .map((e) => {
      const text = (k) =>
        typeof e[k] === 'string' || typeof e[k] === 'number' ? String(e[k]).trim().slice(0, EXP_FIELD_MAX[k]) : ''
      return {
        role: text('role'),
        company: text('company'),
        start_date: text('start_date'),
        end_date: text('end_date'),
        is_current: e.is_current === true || e.is_current === 'true' || e.is_current === 1 || e.is_current === '1',
        period: text('period'),
        activities: text('activities'),
      }
    })
    .filter((e) => !isBlankExperience(e))
    .slice(0, MAX_EXPERIENCES)
}

/**
 * Lê a lista enviada à API. Devolve { provided, list } ou { error }:
 *  - campo ausente → provided: false (o histórico salvo é preservado);
 *  - JSON inválido ou itens que não são objetos → error (nada é gravado);
 *  - lista válida (inclusive vazia) → provided: true, já sanitizada.
 */
export function parseExperiencesInput(value) {
  if (value === undefined) return { provided: false, list: [] }
  let raw = value
  if (typeof value === 'string') {
    try {
      raw = JSON.parse(value)
    } catch {
      return { error: 'Lista de experiências profissionais inválida.' }
    }
  }
  if (!Array.isArray(raw) || raw.some((e) => !e || typeof e !== 'object' || Array.isArray(e))) {
    return { error: 'Lista de experiências profissionais inválida.' }
  }
  return { provided: true, list: sanitizeExperiences(raw) }
}

/** Lê o "não possuo experiência": true, false ou undefined (não enviado → preserva) */
export function parseNoExperienceFlag(value) {
  if (value === undefined || value === null || value === '') return undefined
  if (value === true || value === 1 || value === '1' || value === 'true' || value === 'on') return true
  return false
}

function monthKey(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})$/)
  return m ? Number(m[1]) * 12 + Number(m[2]) : null
}

function experienceKey(e) {
  return [e?.role, e?.company].map((v) => String(v ?? '').trim()).join('|')
}

function datesKey(e) {
  return [e?.start_date, e?.end_date].map((v) => String(v ?? '').trim()).join('|')
}

/**
 * Mensagem de erro para as experiências preenchidas, ou '' se estiver tudo certo.
 * Cartões vazios são ignorados; nenhuma experiência é obrigatória.
 * `saved`: experiências já gravadas — uma com o mesmo cargo e a mesma empresa
 * continua aceita mesmo sem empresa (cadastros antigos), e datas que já estavam
 * gravadas não são recusadas, para não travar o perfil. Usada no navegador e na API.
 */
export function experienceValidationError(experiences, { saved = [] } = {}) {
  const list = Array.isArray(experiences) ? experiences : []
  const savedList = Array.isArray(saved) ? saved : []
  const savedKeys = new Set(savedList.map(experienceKey))
  const savedDates = new Set(savedList.map((e) => `${experienceKey(e)}#${datesKey(e)}`))
  for (let i = 0; i < list.length; i++) {
    const e = list[i]
    if (isBlankExperience(e)) continue
    const label = `experiência #${i + 1}`
    const unchanged = savedKeys.has(experienceKey(e))
    if (!unchanged && !String(e.role || '').trim()) return `Informe o cargo ou função da ${label}, ou remova-a.`
    if (!unchanged && !String(e.company || '').trim()) return `Informe a empresa da ${label}, ou remova-a.`
    const start = monthKey(e.start_date)
    const end = monthKey(e.end_date)
    const savedSameDates = savedDates.has(`${experienceKey(e)}#${datesKey(e)}`)
    if (!e.is_current && !savedSameDates && start !== null && end !== null && end < start) {
      return `A data de saída da ${label} é anterior à data de início.`
    }
  }
  return ''
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Bloco "Experiência Profissional" das telas do RH: as experiências informadas,
 * "Sem experiência profissional" (declaração do candidato) ou "Não informada".
 * Nenhum cargo, empresa ou período é exibido se não tiver sido informado.
 */
export function experienceSectionHtml(candidate = {}) {
  const list = sanitizeExperiences(candidate.experiences)
  const declared =
    !list.length && (candidate.no_experience === true || isNoExperienceDeclared(candidate.experience_years))
  let body
  if (list.length) {
    body = `<ul style="margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 0.5rem;">${list
      .map((e) => {
        const head = [e.role ? `<strong>${escapeHtml(e.role)}</strong>` : '', e.company ? escapeHtml(e.company) : '']
          .filter(Boolean)
          .join(' · ')
        const period = e.period
          ? `<div style="color: var(--ael-muted); font-size: 0.75rem;">${escapeHtml(e.period)}</div>`
          : ''
        const acts = e.activities
          ? `<div style="font-size: 0.8125rem; margin-top: 0.25rem; white-space: pre-line;">${escapeHtml(e.activities)}</div>`
          : ''
        return `<li style="background: #ffffff; border: 1px solid var(--ael-line); border-radius: var(--ael-radius-md); padding: 0.625rem 0.75rem;">${head}${period}${acts}</li>`
      })
      .join('')}</ul>`
  } else {
    body = `<p style="margin: 0; font-size: 0.875rem; color: var(--ael-ink);">${declared ? `${NO_EXPERIENCE_LABEL} (busca o primeiro emprego)` : NOT_INFORMED_LABEL}</p>`
  }
  return `
    <div style="margin-bottom: 1.25rem;" data-testid="rh-experience">
      <span style="color: var(--ael-muted); display: block; font-size: 0.75rem; margin-bottom: 0.35rem;">Experiência Profissional${list.length ? ` (${list.length})` : ''}</span>
      ${body}
    </div>`
}
