/**
 * A&L Talent — Níveis de escolaridade (configuração única do sistema)
 *
 * Usada pelo cadastro no Banco de Talentos / candidatura às vagas, pela edição
 * do perfil do candidato, pelas telas e filtros do RH e pela API (server/).
 * O `value` é o texto gravado no campo extra "Escolaridade" do OpenCATS e na
 * lista "Formacao Academica"; a mesma lista é a opção do dropdown do OpenCATS
 * (ver scripts/008_escolaridade_niveis_basicos.sql).
 *
 * Valores antigos nunca são reescritos: os que já existem nos cadastros e não
 * fazem parte da lista atual continuam valendo e aparecem como estão.
 *
 * Módulo puro (sem DOM).
 */

/** Grupos para os filtros do RH (ordem de exibição) */
/** keywords: trechos usados no filtro por grupo para achar também textos livres (OpenCATS/importação) */
export const EDUCATION_GROUPS = [
  { key: 'fundamental', label: 'Ensino Fundamental', keywords: ['Fundamental'] },
  { key: 'medio', label: 'Ensino Médio', keywords: ['Médio'] },
  { key: 'tecnico', label: 'Curso Técnico', keywords: ['Técnico'] },
  { key: 'superior', label: 'Ensino Superior', keywords: ['Superior'] },
  { key: 'pos', label: 'Pós-Graduação / MBA', keywords: ['Pós-Gradua', 'Especializa', 'MBA'] },
  { key: 'mestrado', label: 'Mestrado / Doutorado', keywords: ['Mestrado', 'Doutorado'] },
]

const STATUS_DONE = 'Concluído'
const STATUS_IN_PROGRESS = 'Em andamento'
const STATUS_INCOMPLETE = 'Incompleto'

/** Lista oficial, do nível mais básico ao mais alto */
export const EDUCATION_LEVELS = [
  {
    value: 'Ensino Fundamental Incompleto',
    label: 'Ensino Fundamental Incompleto',
    group: 'fundamental',
    status: STATUS_INCOMPLETE,
  },
  {
    value: 'Ensino Fundamental Completo',
    label: 'Ensino Fundamental Completo',
    group: 'fundamental',
    status: STATUS_DONE,
  },
  { value: 'Ensino Médio Incompleto', label: 'Ensino Médio Incompleto', group: 'medio', status: STATUS_INCOMPLETE },
  { value: 'Ensino Médio Completo', label: 'Ensino Médio Completo', group: 'medio', status: STATUS_DONE },
  {
    value: 'Técnico em Andamento',
    label: 'Curso Técnico (em andamento)',
    group: 'tecnico',
    status: STATUS_IN_PROGRESS,
  },
  { value: 'Técnico Completo', label: 'Curso Técnico (completo)', group: 'tecnico', status: STATUS_DONE },
  {
    value: 'Superior em Andamento',
    label: 'Ensino Superior (em andamento)',
    group: 'superior',
    status: STATUS_IN_PROGRESS,
  },
  {
    value: 'Superior Completo',
    label: 'Ensino Superior (completo / graduação)',
    group: 'superior',
    status: STATUS_DONE,
  },
  { value: 'Pós-Graduação / MBA', label: 'Pós-Graduação / MBA / Especialização', group: 'pos', status: '' },
  { value: 'Mestrado / Doutorado', label: 'Mestrado / Doutorado', group: 'mestrado', status: '' },
]

/**
 * Valores gravados por versões anteriores da edição de perfil. Continuam
 * reconhecidos (filtros e regras), sem conversão automática do dado gravado.
 * "Ensino Fundamental" não diz se é completo ou incompleto: fica sem situação
 * até o candidato escolher um dos níveis novos.
 */
export const LEGACY_EDUCATION_LEVELS = [
  { value: 'Superior Cursando', label: 'Ensino Superior (cursando)', group: 'superior', status: STATUS_IN_PROGRESS },
  { value: 'Técnico Cursando', label: 'Curso Técnico (cursando)', group: 'tecnico', status: STATUS_IN_PROGRESS },
  { value: 'Pós-Graduação / Especialização', label: 'Pós-Graduação / Especialização', group: 'pos', status: '' },
  {
    value: 'Ensino Fundamental',
    label: 'Ensino Fundamental (completo ou incompleto não informado)',
    group: 'fundamental',
    status: '',
    ambiguous: true,
  },
]

/** Valores aceitos antes pelo filtro do RH (busca por trecho do texto) */
const LEGACY_FILTER_ALIASES = {
  'Ensino Fundamental': 'fundamental',
  'Ensino Médio': 'medio',
  Técnico: 'tecnico',
  Superior: 'superior',
  'Pós-Graduação': 'pos',
  Mestrado: 'mestrado',
}

/** Grupos em que o nome do curso é obrigatório */
const COURSE_REQUIRED_GROUPS = new Set(['tecnico', 'superior', 'pos', 'mestrado'])

export const GROUP_FILTER_PREFIX = 'grupo:'

const norm = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('pt-BR')

const KNOWN = new Map([...EDUCATION_LEVELS, ...LEGACY_EDUCATION_LEVELS].map((l) => [norm(l.value), l]))

/** Definição do nível (oficial ou antigo); null quando vazio ou desconhecido */
export function findEducationLevel(value) {
  return KNOWN.get(norm(value)) || null
}

/** true para um nível da lista oficial atual */
export function isCurrentEducationLevel(value) {
  const key = norm(value)
  return EDUCATION_LEVELS.some((l) => norm(l.value) === key)
}

/** Texto para exibição; valores desconhecidos (ex.: digitados no OpenCATS) aparecem como estão */
export function describeEducationLevel(value, fallback = 'Não informada') {
  const text = String(value ?? '').trim()
  if (!text) return fallback
  return findEducationLevel(text)?.label || text
}

/**
 * O curso só é exigido em técnico, superior e pós. Ensino Fundamental e Médio
 * (e valores desconhecidos, para não bloquear cadastros antigos) não exigem.
 */
export function educationRequiresCourse(value) {
  const def = findEducationLevel(value)
  return Boolean(def && COURSE_REQUIRED_GROUPS.has(def.group))
}

/** true para níveis incompletos (sem data de conclusão) */
export function isIncompleteEducationLevel(value) {
  return findEducationLevel(value)?.status === STATUS_INCOMPLETE
}

/**
 * Situação da formação a partir do nível. Para nível sem situação própria
 * (pós, mestrado, desconhecido), mantém a situação já informada.
 */
export function educationStatusFor(value, current = '') {
  const def = findEducationLevel(value)
  if (def?.ambiguous) return ''
  return def?.status || String(current ?? '').trim() || ''
}

const MAX_EDUCATIONS = 20
const EDU_FIELD_MAX = { level: 120, course: 200, institution: 200, year: 20 }

/**
 * Normaliza a lista de formações recebida pela API: só textos, tamanho
 * limitado e situação coerente com o nível. Não troca o nível informado.
 * Formações totalmente em branco são descartadas (a 1ª preenchida vira a principal).
 */
export function sanitizeEducations(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .slice(0, MAX_EDUCATIONS)
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
    .map((e) => {
      const text = (k) =>
        typeof e[k] === 'string' || typeof e[k] === 'number' ? String(e[k]).trim().slice(0, EDU_FIELD_MAX[k]) : ''
      const level = text('level')
      return {
        level,
        course: text('course'),
        institution: text('institution'),
        year: text('year'),
        status: educationStatusFor(level, typeof e.status === 'string' ? e.status.slice(0, 40) : ''),
      }
    })
    .filter((e) => e.level || e.course || e.institution || e.year)
}

/**
 * Opções do <select>: lista oficial e, se o candidato tiver um valor antigo
 * ou desconhecido, esse valor como opção própria já selecionada — nada é
 * trocado sem o candidato escolher. Sem valor, "Selecione..." fica marcado.
 * Devolve objetos simples; a tela monta o HTML com o seu escape.
 */
export function educationSelectOptions(current) {
  // Comparação exata: "superior completo" gravado assim continua como está, sem ser reescrito
  const text = String(current ?? '').trim()
  const options = [{ value: '', label: 'Selecione o nível...', selected: !text, placeholder: true }]
  let matched = false
  for (const l of EDUCATION_LEVELS) {
    const selected = Boolean(text) && l.value === text
    if (selected) matched = true
    options.push({ value: l.value, label: l.label, selected })
  }
  if (text && !matched) {
    const legacy = findEducationLevel(text)
    options.push({
      value: text,
      label: `${legacy?.label || text} — cadastro anterior`,
      selected: true,
      legacy: true,
    })
  }
  return options
}

/** Opções do filtro do RH: grupos e níveis específicos */
export function educationFilterOptions() {
  return {
    groups: EDUCATION_GROUPS.map((g) => ({ value: `${GROUP_FILTER_PREFIX}${g.key}`, label: g.label })),
    levels: EDUCATION_LEVELS.map((l) => ({ value: l.value, label: l.label })),
  }
}

/**
 * Valores exatos de "Escolaridade" que atendem ao filtro, incluindo os
 * equivalentes antigos. null quando o filtro não é reconhecido.
 *  - "grupo:fundamental" → todos os níveis do grupo (inclui o antigo "Ensino Fundamental")
 *  - "Superior em Andamento" → ele e o antigo "Superior Cursando"
 *  - "Ensino Fundamental Completo" → só ele (o antigo, sem situação, não entra)
 */
export function educationFilterValues(filter) {
  const raw = String(filter ?? '').trim()
  if (!raw) return null
  let groupKey = null
  if (raw.toLowerCase().startsWith(GROUP_FILTER_PREFIX)) groupKey = raw.slice(GROUP_FILTER_PREFIX.length).trim()
  else if (LEGACY_FILTER_ALIASES[raw]) groupKey = LEGACY_FILTER_ALIASES[raw]

  const all = [...EDUCATION_LEVELS, ...LEGACY_EDUCATION_LEVELS]
  if (groupKey) {
    if (!EDUCATION_GROUPS.some((g) => g.key === groupKey)) return null
    return all.filter((l) => l.group === groupKey).map((l) => l.value)
  }

  const def = EDUCATION_LEVELS.find((l) => norm(l.value) === norm(raw))
  if (!def) return null
  return all.filter((l) => l.group === def.group && l.status === def.status).map((l) => l.value)
}

/**
 * Trechos de texto para o filtro por grupo (só "grupo:..." e os filtros antigos),
 * para incluir valores digitados fora da lista (ex.: "Ensino Superior Completo").
 * Nível específico não usa trecho: só o valor exato e os equivalentes antigos.
 */
export function educationFilterKeywords(filter) {
  const raw = String(filter ?? '').trim()
  let groupKey = null
  if (raw.toLowerCase().startsWith(GROUP_FILTER_PREFIX)) groupKey = raw.slice(GROUP_FILTER_PREFIX.length).trim()
  else if (LEGACY_FILTER_ALIASES[raw]) groupKey = LEGACY_FILTER_ALIASES[raw]
  return EDUCATION_GROUPS.find((g) => g.key === groupKey)?.keywords || []
}

/** Formação vazia para um novo cadastro: sem nível pré-selecionado */
export function emptyEducation() {
  return { level: '', course: '', institution: '', year: '', status: '' }
}

const escapeHtml = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  )

/** <option>s do nível de escolaridade (com escape), para as telas da SPA */
export function educationOptionsHtml(current) {
  return educationSelectOptions(current)
    .map(
      (o) =>
        `<option value="${escapeHtml(o.value)}"${o.selected ? ' selected' : ''}${o.placeholder ? ' disabled' : ''}>${escapeHtml(o.label)}</option>`
    )
    .join('')
}

/** <option>s do filtro de escolaridade do RH */
export function educationFilterOptionsHtml(current = '') {
  const { groups, levels } = educationFilterOptions()
  const opt = (o) =>
    `<option value="${escapeHtml(o.value)}"${o.value === current ? ' selected' : ''}>${escapeHtml(o.label)}</option>`
  return `<option value=""${current ? '' : ' selected'}>Toda Escolaridade</option>
    <optgroup label="Por grupo">${groups.map((g) => opt({ ...g, label: `${g.label} (todos)` })).join('')}</optgroup>
    <optgroup label="Nível específico">${levels.map(opt).join('')}</optgroup>`
}

/** Rótulo do campo de curso conforme o nível escolhido */
export function educationCourseLabel(level) {
  return educationRequiresCourse(level) ? 'Curso / Área de Formação *' : 'Curso / Área de Formação (opcional)'
}

/**
 * Validação das formações do formulário: nível obrigatório em cada formação;
 * curso só para técnico, superior e pós; data de conclusão nunca obrigatória.
 * O nível nunca impede a candidatura. Devolve a mensagem de erro ou ''.
 * allowBlank (edição do perfil): formação toda em branco não é cobrada, para não
 * travar a edição de quem nunca informou escolaridade (cadastros antigos/OpenCATS).
 * saved (edição do perfil): formações já gravadas, como vieram do servidor. Uma
 * formação que o candidato não alterou (mesmo nível e curso) não é cobrada: quem
 * tem "Superior Completo" sem curso de versões antigas continua salvando o perfil.
 */
export function educationValidationError(educations, { allowBlank = false, saved = [] } = {}) {
  const key = (e) => `${String(e?.level ?? '').trim()}|${String(e?.course ?? '').trim()}`
  const unchanged = new Set((Array.isArray(saved) ? saved : []).map(key))
  const list = Array.isArray(educations) ? educations : []
  if (!list.length) return allowBlank ? '' : 'Selecione o nível de escolaridade.'
  for (let i = 0; i < list.length; i++) {
    const e = list[i] || {}
    const which = list.length > 1 ? ` da formação #${i + 1}` : ''
    const blank = ['level', 'course', 'institution', 'year'].every((k) => !String(e[k] ?? '').trim())
    if (allowBlank && blank) continue
    if (!String(e.level ?? '').trim()) return `Selecione o nível de escolaridade${which}.`
    if (educationRequiresCourse(e.level) && !String(e.course ?? '').trim() && !unchanged.has(key(e))) {
      return `Informe o curso ou área de formação${which}.`
    }
  }
  return ''
}
