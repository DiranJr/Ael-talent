import { describe, expect, it } from 'vitest'
import { formatCandidateProfile } from '../../server/helpers.js'
import {
  describeCandidateExperience,
  describeExperienceTime,
  EXPERIENCE_FILTER_NOT_INFORMED,
  EXPERIENCE_FILTER_OPTIONS,
  emptyExperience,
  experienceSectionHtml,
  experienceValidationError,
  isBlankExperience,
  isNoExperienceDeclared,
  NO_EXPERIENCE_VALUE,
  parseExperiencesInput,
  parseNoExperienceFlag,
  sanitizeExperiences,
} from '../../src/utils/experiences.js'

const full = {
  role: 'Operador de Escavadeira',
  company: 'Mineração Fictícia',
  start_date: '2020-03',
  end_date: '',
  is_current: true,
  period: '03/2020 até o momento',
  activities: 'Operação e manutenção diária',
}

describe('Experiência profissional — opcional', () => {
  it('cartão vazio (inclusive com "trabalho atual" marcado por padrão) não é experiência', () => {
    expect(isBlankExperience(emptyExperience())).toBe(true)
    expect(isBlankExperience({ ...emptyExperience(), is_current: true, period: 'Até o momento' })).toBe(true)
    expect(isBlankExperience({ role: '  ', company: '' })).toBe(true)
    expect(isBlankExperience({ role: 'Ajudante' })).toBe(false)
    expect(isBlankExperience({ period: '2018 - 2020' })).toBe(false)
  })

  it('nenhuma experiência é obrigatória: lista vazia ou só com cartões em branco é válida', () => {
    expect(experienceValidationError([])).toBe('')
    expect(experienceValidationError(undefined)).toBe('')
    expect(experienceValidationError([emptyExperience(), { ...emptyExperience(), period: 'Até o momento' }])).toBe('')
  })

  it('experiência começada precisa de cargo e empresa; datas coerentes', () => {
    expect(experienceValidationError([{ ...emptyExperience(), company: 'Construtora X' }])).toMatch(/cargo/)
    expect(experienceValidationError([{ ...emptyExperience(), role: 'Pedreiro' }])).toMatch(/empresa/)
    expect(experienceValidationError([emptyExperience(), { ...emptyExperience(), role: 'Pedreiro' }])).toMatch(
      /experiência #2/
    )
    expect(
      experienceValidationError([{ role: 'A', company: 'B', start_date: '2022-05', end_date: '2021-01', is_current: false }])
    ).toMatch(/anterior/)
    expect(experienceValidationError([full])).toBe('')
  })

  it('experiência antiga sem empresa, não alterada, continua aceita', () => {
    const legacy = { role: 'Servente', company: '', period: '2015 - 2017' }
    expect(experienceValidationError([legacy])).toMatch(/empresa/)
    expect(experienceValidationError([legacy], { saved: [legacy] })).toBe('')
    expect(experienceValidationError([{ ...legacy, role: 'Outro' }], { saved: [legacy] })).toMatch(/empresa/)
    // Datas reconstruídas pelo formulário não tiram a exceção do registro antigo
    expect(experienceValidationError([{ ...legacy, start_date: '2015-12' }], { saved: [legacy] })).toBe('')
    // Datas invertidas já gravadas não travam o perfil; novas datas invertidas, sim
    const inverted = { role: 'A', company: 'B', start_date: '2022-05', end_date: '2021-01', is_current: false }
    expect(experienceValidationError([inverted], { saved: [inverted] })).toBe('')
    expect(experienceValidationError([{ ...inverted, end_date: '2020-01' }], { saved: [inverted] })).toMatch(/anterior/)
  })

  it('sanitizeExperiences: descarta vazios e lixo, limita tamanho, não inventa dados', () => {
    expect(sanitizeExperiences([emptyExperience(), full, null, 'x', [1], 42])).toEqual([full])
    expect(sanitizeExperiences('x')).toEqual([])
    expect(sanitizeExperiences({ role: 'A' })).toEqual([])
    const only = sanitizeExperiences([{ role: 'Ajudante', company: 'Obra', extra: '<script>' }])[0]
    expect(only).toEqual({
      role: 'Ajudante',
      company: 'Obra',
      start_date: '',
      end_date: '',
      is_current: false,
      period: '',
      activities: '',
    })
    expect(sanitizeExperiences([{ role: { a: 1 }, company: 'Obra' }])[0].role).toBe('')
    expect(sanitizeExperiences([{ role: 'x'.repeat(500), company: 'B' }])[0].role).toHaveLength(150)
    // Empresa cabe em candidate.current_employer (VARCHAR 128)
    expect(sanitizeExperiences([{ role: 'A', company: 'y'.repeat(500) }])[0].company).toHaveLength(128)
    expect(sanitizeExperiences(Array.from({ length: 30 }, () => ({ role: 'A', company: 'B' })))).toHaveLength(20)
    // Cartões vazios no começo não ocupam o lugar de experiências reais
    expect(sanitizeExperiences([...Array.from({ length: 25 }, emptyExperience), full])).toEqual([full])
  })

  it('parseExperiencesInput: ausente preserva, vazio é intencional, estrutura inválida é recusada', () => {
    expect(parseExperiencesInput(undefined)).toEqual({ provided: false, list: [] })
    expect(parseExperiencesInput('[]')).toEqual({ provided: true, list: [] })
    expect(parseExperiencesInput(JSON.stringify([emptyExperience()]))).toEqual({ provided: true, list: [] })
    expect(parseExperiencesInput(JSON.stringify([full])).list).toEqual([full])
    expect(parseExperiencesInput([full]).list).toEqual([full])
    for (const bad of ['{quebrado', '"texto"', '{"role":"A"}', '[1,2]', '[null]', '[[]]', 'null', '42', 7, {}]) {
      expect(parseExperiencesInput(bad).error, String(bad)).toMatch(/inválida/)
    }
  })

  it('parseNoExperienceFlag: distingue marcado, desmarcado e não enviado', () => {
    for (const v of ['1', 'true', 'on', true, 1]) expect(parseNoExperienceFlag(v)).toBe(true)
    for (const v of ['0', 'false', 'não', false, 0]) expect(parseNoExperienceFlag(v)).toBe(false)
    for (const v of [undefined, null, '']) expect(parseNoExperienceFlag(v)).toBeUndefined()
  })

  it('declaração de primeiro emprego usa a opção existente do OpenCATS e é distinta de "não informada"', () => {
    expect(NO_EXPERIENCE_VALUE).toBe('Sem experiência (Primeiro emprego)')
    expect(isNoExperienceDeclared(NO_EXPERIENCE_VALUE)).toBe(true)
    expect(isNoExperienceDeclared('Sem+experiência+(Primeiro+emprego)')).toBe(true)
    expect(isNoExperienceDeclared('sem experiencia')).toBe(true)
    expect(isNoExperienceDeclared('')).toBe(false)
    expect(isNoExperienceDeclared(undefined)).toBe(false)
    expect(isNoExperienceDeclared('1 a 3 anos')).toBe(false)
    expect(describeExperienceTime(NO_EXPERIENCE_VALUE)).toBe('Sem experiência profissional')
    expect(describeExperienceTime('')).toBe('Não informada')
    expect(describeExperienceTime(null)).toBe('Não informada')
    expect(describeExperienceTime('3 a 5 anos')).toBe('3 a 5 anos')
  })

  it('resumo da lista do RH: nunca mostra "sem experiência" para quem não informou', () => {
    expect(describeCandidateExperience({})).toBe('Não informada')
    expect(describeCandidateExperience({ experience_years: null, experiences: [] })).toBe('Não informada')
    expect(describeCandidateExperience({ experience_years: NO_EXPERIENCE_VALUE })).toBe('Sem experiência profissional')
    expect(describeCandidateExperience({ experience_years: '5 a 10 anos', experiences: [full] })).toBe('5 a 10 anos')
    expect(describeCandidateExperience({ experiences: [full, full] })).toBe('2 experiências informadas')
    expect(describeCandidateExperience({ experiences: [emptyExperience()] })).toBe('Não informada')
  })

  it('filtro do RH: inclui "Menos de 1 ano" (opção do OpenCATS) e "Não informada"', () => {
    const values = EXPERIENCE_FILTER_OPTIONS.map((o) => o.value)
    expect(values).toContain('Sem experiência')
    expect(values).toContain('Menos de 1 ano')
    expect(values).toContain(EXPERIENCE_FILTER_NOT_INFORMED)
  })

  it('bloco do RH: lista experiências reais, a declaração ou "Não informada" — com escape', () => {
    expect(experienceSectionHtml({ experiences: [] })).toContain('Não informada')
    expect(experienceSectionHtml({ experiences: [], no_experience: true })).toContain('Sem experiência profissional')
    expect(experienceSectionHtml({ experience_years: NO_EXPERIENCE_VALUE })).toContain('Sem experiência profissional')
    const html = experienceSectionHtml({
      experiences: [{ role: '<img src=x onerror=alert(1)>', company: 'Obra "A"', period: '2019' }],
    })
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
    expect(html).toContain('Obra &quot;A&quot;')
    expect(html).not.toContain('Não informada')
    // Cartão vazio gravado por versões antigas não aparece como experiência
    expect(experienceSectionHtml({ experiences: [{ role: '', company: '', period: '', activities: '' }] })).toContain(
      'Não informada'
    )
  })
})

describe('formatCandidateProfile — experiência e resumo sem valores inventados', () => {
  const cand = { candidate_id: 1, first_name: 'A', last_name: 'B' }

  it('sem histórico: lista vazia, sem "1 a 3 anos", sem resumo', () => {
    const p = formatCandidateProfile(cand, {})
    expect(p.experiences).toEqual([])
    expect(p.experience_years).toBe('')
    expect(p.no_experience).toBe(false)
    expect(p.notes).toBe('')
  })

  it('declaração de primeiro emprego chega ao perfil', () => {
    const p = formatCandidateProfile(cand, { 'Tempo de Experiencia': NO_EXPERIENCE_VALUE })
    expect(p.no_experience).toBe(true)
    expect(p.experiences).toEqual([])
  })

  it('histórico existente é preservado com datas e atividades; vazios antigos somem', () => {
    const p = formatCandidateProfile(cand, {
      'Historico Profissional': JSON.stringify([{ role: '', company: '', period: '', activities: '' }, full]),
      'Tempo de Experiencia': '3 a 5 anos',
    })
    expect(p.experiences).toEqual([full])
    expect(p.experience_years).toBe('3 a 5 anos')
    expect(p.no_experience).toBe(false)
  })

  it('histórico com estrutura inesperada não quebra o perfil', () => {
    expect(formatCandidateProfile(cand, { 'Historico Profissional': '{"role":"A"}' }).experiences).toEqual([])
    expect(formatCandidateProfile(cand, { 'Historico Profissional': '"texto"' }).experiences).toEqual([])
  })

  it('histórico ilegível: usa só empresa/cargo gravados, nunca o cargo desejado nem período inventado', () => {
    const p = formatCandidateProfile(
      { ...cand, current_employer: 'Construtora Fictícia' },
      { 'Historico Profissional': '{quebrado', 'Ultimo Cargo': 'Pedreiro', 'Cargo Desejado': 'Pedreiro', 'Tempo de Experiencia': '1 a 3 anos' }
    )
    expect(p.experiences).toHaveLength(1)
    expect(p.experiences[0].company).toBe('Construtora Fictícia')
    expect(p.experiences[0].role).toBe('')
    expect(p.experiences[0].period).toBe('')
    expect(formatCandidateProfile(cand, { 'Historico Profissional': '{quebrado' }).experiences).toEqual([])
  })
})
