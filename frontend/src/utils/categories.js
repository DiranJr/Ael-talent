/**
 * A&L Talent — Utilitários de categorias de múltipla escolha
 * (Áreas de Interesse e categorias de CNH do candidato)
 *
 * Os valores são persistidos em uma única linha de `extra_field` do OpenCATS,
 * como texto separado por "; " (ex.: "Engenharia; Meio Ambiente").
 *
 * Módulo puro (sem DOM): usado pelas telas da SPA e pela API em server/.
 */

export const LIST_SEPARATOR = '; '

export const MAX_LIST_ITEMS = 100
export const MAX_ITEM_LENGTH = 128

/** Capacidade de `extra_field.value` (TEXT do OpenCATS), em bytes */
export const EXTRA_FIELD_VALUE_MAX_BYTES = 65535

/** true quando o texto cabe inteiro em `extra_field.value` (sem truncamento) */
export function fitsExtraFieldValue(text) {
  return new TextEncoder().encode(String(text ?? '')).length <= EXTRA_FIELD_VALUE_MAX_BYTES
}

/** Usada quando a configuração 'Area de Interesse' não existe no OpenCATS */
export const DEFAULT_INTEREST_AREAS = [
  'Administrativo',
  'Engenharia',
  'Operacional',
  'Segurança do Trabalho',
  'Recursos Humanos',
  'Financeiro',
  'Suprimentos',
  'Planejamento',
  'Meio Ambiente',
  'Outra',
]

export const CNH_NONE = 'Não possui'

/** Mesmos rótulos já usados no OpenCATS, para manter os cadastros antigos compatíveis */
export const CNH_CATEGORIES = [
  { letter: 'A', value: 'Categoria A (Moto)' },
  { letter: 'B', value: 'Categoria B (Carro)' },
  { letter: 'C', value: 'Categoria C (Caminhão)' },
  { letter: 'D', value: 'Categoria D (Ônibus/Vans)' },
  { letter: 'E', value: 'Categoria E (Carretas/Pesados)' },
]

/** Limpa um item: sem espaços sobrando e sem ";", que é reservado ao separador */
export function cleanItem(value) {
  return String(value ?? '')
    .replace(/;/g, ',')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Chave de comparação que ignora maiúsculas, acentos e espaços externos */
export function categoryKey(value) {
  return cleanItem(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/** Remove vazios e repetidos, mantendo a primeira grafia encontrada */
export function dedupeItems(items) {
  const seen = new Map()
  for (const raw of items || []) {
    const item = cleanItem(raw)
    const key = categoryKey(item)
    if (key && !seen.has(key)) seen.set(key, item)
  }
  return [...seen.values()]
}

/** Converte o valor salvo (texto ou lista de textos) em lista de itens */
export function parseList(value) {
  const parts = Array.isArray(value) ? value : [value]
  return dedupeItems(parts.flatMap((part) => String(part ?? '').split(';')))
}

/** Converte a lista de itens no texto que é persistido */
export function serializeList(items) {
  return dedupeItems(items).join(LIST_SEPARATOR)
}

/**
 * Decodifica `extra_field_options` do OpenCATS
 * (itens separados por vírgula, com "+" e percent-encoding)
 */
export function decodeFieldOptions(raw) {
  return dedupeItems(
    String(raw ?? '')
      .split(',')
      .map((part) => {
        const text = part.replace(/\+/g, ' ')
        try {
          return decodeURIComponent(text)
        } catch {
          return text
        }
      })
  )
}

/** Une listas de áreas sem repetição, em ordem alfabética e com "Outra" no final */
export function buildInterestAreas(...lists) {
  const isOther = (item) => categoryKey(item) === 'outra'
  return dedupeItems(lists.flat()).sort((a, b) => isOther(a) - isOther(b) || a.localeCompare(b, 'pt-BR'))
}

/**
 * Opções a exibir: as disponíveis mais os valores já salvos que saíram da lista,
 * para que nenhuma escolha anterior do candidato desapareça da tela.
 */
export function mergeOptions(options, selected) {
  const merged = (options || []).map((o) => ({ value: cleanItem(o.value), label: o.label || o.value }))
  const known = new Set(merged.map((o) => categoryKey(o.value)))
  for (const item of dedupeItems(selected)) {
    if (!known.has(categoryKey(item))) merged.push({ value: item, label: item })
  }
  return merged
}

/** Letras de CNH contidas em um item ("Categoria AB (Carro e Moto)", "B", "A e D") ou null */
function cnhLetters(item) {
  const text = item
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(cnh|categorias?|cat)\b\.?/gi, ' ')
    .replace(/(\S)\s+e\s+(?=\S)/g, '$1 ')
  const tokens = text.split(/[\s,/+&-]+/).filter(Boolean)
  const letters = tokens.join('').toUpperCase().split('')

  // Token com letra repetida não é combinação de categorias (ex.: "ACC", ciclomotor)
  const valid =
    tokens.length > 0 && tokens.every((t) => /^[a-e]{1,5}$/i.test(t) && new Set(t.toUpperCase()).size === t.length)
  return valid ? letters : null
}

/**
 * Normaliza a CNH (valor salvo, inclusive formatos antigos) para a lista de rótulos.
 * "Não possui" só permanece quando não há nenhuma categoria; itens não reconhecidos são mantidos.
 */
export function parseCnh(value) {
  const letters = new Set()
  const unknown = []
  let hasNone = false

  for (const item of parseList(value)) {
    const found = cnhLetters(item)
    if (found) {
      for (const letter of found) letters.add(letter)
    } else if (/^(nao|sem cnh|nenhuma)\b/.test(categoryKey(item))) {
      hasNone = true
    } else {
      unknown.push(item)
    }
  }

  const list = [...CNH_CATEGORIES.filter((c) => letters.has(c.letter)).map((c) => c.value), ...unknown]
  return list.length || !hasNone ? list : [CNH_NONE]
}
