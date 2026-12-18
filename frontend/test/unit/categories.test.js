import { describe, expect, it } from 'vitest'
import {
  getCategoryPickerValues,
  renderCnhPicker,
  renderInterestAreaPicker,
} from '../../src/components/CategoryPicker.js'
import {
  buildInterestAreas,
  DEFAULT_INTEREST_AREAS,
  decodeFieldOptions,
  EXTRA_FIELD_VALUE_MAX_BYTES,
  fitsExtraFieldValue,
  MAX_ITEM_LENGTH,
  MAX_LIST_ITEMS,
  mergeOptions,
  parseCnh,
  parseList,
  serializeList,
} from '../../src/utils/categories.js'

const checkedValues = (html) =>
  [...html.matchAll(/<input([^>]*)>/g)].filter((m) => /\schecked\b/.test(m[1])).map((m) => m[1].match(/value="([^"]*)"/)[1])

describe('categories — listas de múltipla escolha', () => {
  it('deve serializar e reler a mesma seleção', () => {
    const areas = ['Engenharia', 'Segurança do Trabalho', 'Meio Ambiente']
    expect(serializeList(areas)).toBe('Engenharia; Segurança do Trabalho; Meio Ambiente')
    expect(parseList(serializeList(areas))).toEqual(areas)
  })

  it('deve carregar valor único antigo, inclusive com vírgula, como um item', () => {
    expect(parseList('Engenharia')).toEqual(['Engenharia'])
    expect(parseList('Compras, Estoque e Frota')).toEqual(['Compras, Estoque e Frota'])
  })

  it('deve tratar vazio, null e undefined como lista vazia', () => {
    for (const value of ['', ' ; ', null, undefined, []]) expect(parseList(value)).toEqual([])
    expect(serializeList(null)).toBe('')
  })

  it('deve remover repetidos ignorando caixa, acentos e espaços', () => {
    expect(parseList(['Segurança', ' seguranca ', 'SEGURANÇA; Outra'])).toEqual(['Segurança', 'Outra'])
  })

  it('deve neutralizar ";" dentro de uma opção', () => {
    const saved = serializeList(['Obras; Campo', 'Outra'])
    expect(saved).toBe('Obras, Campo; Outra')
    expect(parseList(saved)).toEqual(['Obras, Campo', 'Outra'])
  })

  it('deve decodificar as opções do OpenCATS sem falhar com percent-encoding inválido', () => {
    expect(decodeFieldOptions('Seguran%C3%A7a+do+Trabalho,Recursos+Humanos,,100%')).toEqual([
      'Segurança do Trabalho',
      'Recursos Humanos',
      '100%',
    ])
    expect(decodeFieldOptions(null)).toEqual([])
  })

  it('deve unir áreas oficiais e departamentos sem repetição, com "Outra" no final', () => {
    expect(buildInterestAreas(['Outra', 'Suprimentos', 'Engenharia'], ['ENGENHARIA ', 'Águas', 'Topografia'])).toEqual([
      'Águas',
      'Engenharia',
      'Suprimentos',
      'Topografia',
      'Outra',
    ])
  })

  it('deve manter visível um valor salvo que saiu da lista de opções', () => {
    const options = [{ value: 'Engenharia', label: 'Engenharia' }]
    expect(mergeOptions(options, ['engenharia', 'Área Extinta']).map((o) => o.value)).toEqual([
      'Engenharia',
      'Área Extinta',
    ])
  })
})

describe('categories — capacidade de extra_field.value (TEXT)', () => {
  it('a maior lista aceita pela API cabe na coluna mesmo com caracteres de 3 bytes', () => {
    const items = Array.from({ length: MAX_LIST_ITEMS }, (_, i) => `Área ${i} `.padEnd(MAX_ITEM_LENGTH, '€'))
    const saved = serializeList(items)
    expect(parseList(saved)).toHaveLength(MAX_LIST_ITEMS)
    expect(fitsExtraFieldValue(saved)).toBe(true)
  })

  it('deve medir em bytes UTF-8, não em caracteres', () => {
    expect(EXTRA_FIELD_VALUE_MAX_BYTES).toBe(65535)
    expect(fitsExtraFieldValue('a'.repeat(65535))).toBe(true)
    expect(fitsExtraFieldValue('a'.repeat(65536))).toBe(false)
    expect(fitsExtraFieldValue('€'.repeat(21845))).toBe(true)
    expect(fitsExtraFieldValue('€'.repeat(21846))).toBe(false)
    expect(fitsExtraFieldValue(null)).toBe(true)
  })
})

describe('categories — CNH', () => {
  const A = 'Categoria A (Moto)'
  const B = 'Categoria B (Carro)'
  const C = 'Categoria C (Caminhão)'
  const D = 'Categoria D (Ônibus/Vans)'
  const E = 'Categoria E (Carretas/Pesados)'

  it.each([
    ['Categoria AB (Carro e Moto)', [A, B]],
    ['Categoria C (Caminhão)', [C]],
    ['Categoria D (Ônibus/Vans)', [D]],
    ['Categoria E (Carretas/Pesados)', [E]],
    ['AB', [A, B]],
    ['b', [B]],
    ['A; D', [A, D]],
    ['A e E', [A, E]],
    ['Categorias A, B e D', [A, B, D]],
    ['CNH cat. B', [B]],
    ['Não possui', ['Não possui']],
    ['Não possuo CNH', ['Não possui']],
    ['Não possui; Categoria B (Carro)', [B]],
    ['', []],
    [undefined, []],
  ])('deve normalizar %j', (value, expected) => {
    expect(parseCnh(value)).toEqual(expected)
  })

  it('deve preservar valor não reconhecido em vez de descartá-lo', () => {
    expect(parseCnh('ACC')).toEqual(['ACC'])
    expect(parseCnh('Permissão internacional; B')).toEqual([B, 'Permissão internacional'])
  })

  it('deve ser estável após salvar e reler', () => {
    const saved = serializeList(parseCnh('A; E'))
    expect(saved).toBe(`${A}; ${E}`)
    expect(serializeList(parseCnh(saved))).toBe(saved)
  })
})

describe('CategoryPicker — HTML', () => {
  it('deve marcar os valores salvos e oferecer a lista padrão sem opções da API', () => {
    const html = renderInterestAreaPicker({ id: 'areas', selected: ['engenharia', 'Área Extinta'] })
    expect(checkedValues(html)).toEqual(['Engenharia', 'Área Extinta'])
    expect(html.match(/type="checkbox"/g)).toHaveLength(DEFAULT_INTEREST_AREAS.length + 1)
  })

  it('deve escapar valores vindos do banco', () => {
    const html = renderInterestAreaPicker({ id: 'areas', selected: ['"><img src=x onerror=alert(1)>'] })
    expect(html).not.toContain('<img')
  })

  it('deve marcar "Não possui" quando não há CNH informada', () => {
    expect(checkedValues(renderCnhPicker({ id: 'cnh' }))).toEqual(['Não possui'])
    expect(checkedValues(renderCnhPicker({ id: 'cnh', selected: parseCnh('AB') }))).toHaveLength(2)
  })

  it('deve retornar null quando o seletor não está na tela', () => {
    globalThis.document = { getElementById: () => null }
    expect(getCategoryPickerValues('areas')).toBeNull()
    delete globalThis.document
  })
})
