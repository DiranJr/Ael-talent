import { describe, expect, it } from 'vitest'
import { formatCandidateProfile } from '../../server/helpers.js'
import {
  describeEducationLevel,
  EDUCATION_LEVELS,
  educationFilterKeywords,
  educationFilterValues,
  educationOptionsHtml,
  educationRequiresCourse,
  educationSelectOptions,
  educationStatusFor,
  educationValidationError,
  emptyEducation,
  isIncompleteEducationLevel,
  sanitizeEducations,
} from '../../src/utils/educationLevels.js'

const values = EDUCATION_LEVELS.map((l) => l.value)

describe('Níveis de escolaridade — configuração única', () => {
  it('inclui os 4 níveis básicos no início, antes de técnico, superior e pós', () => {
    expect(values.slice(0, 4)).toEqual([
      'Ensino Fundamental Incompleto',
      'Ensino Fundamental Completo',
      'Ensino Médio Incompleto',
      'Ensino Médio Completo',
    ])
    for (const v of [
      'Técnico em Andamento',
      'Técnico Completo',
      'Superior em Andamento',
      'Superior Completo',
      'Pós-Graduação / MBA',
      'Mestrado / Doutorado',
    ]) {
      expect(values).toContain(v)
    }
    expect(new Set(values).size).toBe(values.length)
  })

  it('formação nova não vem com nível escolhido (nada de Superior Completo automático)', () => {
    expect(emptyEducation().level).toBe('')
    const selected = educationSelectOptions('').filter((o) => o.selected)
    expect(selected).toEqual([expect.objectContaining({ value: '', placeholder: true })])
    expect(educationOptionsHtml('')).not.toMatch(/value="Superior Completo" selected/)
  })

  it('valor salvo fica selecionado; valor antigo aparece como está, sem conversão', () => {
    expect(educationSelectOptions('Ensino Médio Incompleto').find((o) => o.selected)?.value).toBe('Ensino Médio Incompleto')
    for (const legacy of ['Ensino Fundamental', 'Superior Cursando', 'Pós-Graduação / Especialização', 'Nível digitado no OpenCATS']) {
      const sel = educationSelectOptions(legacy).filter((o) => o.selected)
      expect(sel).toHaveLength(1)
      expect(sel[0].value).toBe(legacy)
      expect(sel[0].legacy).toBe(true)
    }
  })

  it('comparação exata: valor gravado com outra grafia não é reescrito', () => {
    const sel = educationSelectOptions('superior completo').filter((o) => o.selected)
    expect(sel).toEqual([expect.objectContaining({ value: 'superior completo', legacy: true })])
  })

  it('escapa o HTML das opções (valor vindo do OpenCATS)', () => {
    const html = educationOptionsHtml('"><img src=x onerror=alert(1)>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&quot;&gt;&lt;img')
  })

  it('curso obrigatório só para técnico, superior e pós', () => {
    for (const v of ['Ensino Fundamental Incompleto', 'Ensino Fundamental Completo', 'Ensino Médio Incompleto', 'Ensino Médio Completo', 'Ensino Fundamental']) {
      expect(educationRequiresCourse(v)).toBe(false)
    }
    for (const v of ['Técnico em Andamento', 'Técnico Completo', 'Superior em Andamento', 'Superior Completo', 'Pós-Graduação / MBA', 'Mestrado / Doutorado', 'Superior Cursando']) {
      expect(educationRequiresCourse(v)).toBe(true)
    }
    expect(educationRequiresCourse('valor desconhecido')).toBe(false)
  })

  it('validação: nível obrigatório, curso conforme o nível, data de conclusão nunca obrigatória', () => {
    expect(educationValidationError([emptyEducation()])).toBe('Selecione o nível de escolaridade.')
    expect(educationValidationError([{ level: 'Ensino Fundamental Incompleto', course: '', year: '' }])).toBe('')
    expect(educationValidationError([{ level: 'Ensino Médio Incompleto', course: '', year: '' }])).toBe('')
    expect(educationValidationError([{ level: 'Superior Completo', course: '' }])).toBe('Informe o curso ou área de formação.')
    expect(educationValidationError([{ level: 'Superior Completo', course: 'Direito', year: '' }])).toBe('')
    expect(
      educationValidationError([
        { level: 'Ensino Médio Completo' },
        { level: 'Técnico Completo', course: ' ' },
      ])
    ).toBe('Informe o curso ou área de formação da formação #2.')
    // Edição do perfil: formação já gravada sem curso (versões antigas) não trava o salvamento
    const saved = [{ level: 'Superior Completo', course: '' }]
    expect(educationValidationError([{ level: 'Superior Completo', course: '' }], { allowBlank: true, saved })).toBe('')
    // ...mas trocar o nível para outro que exige curso cobra o curso
    expect(educationValidationError([{ level: 'Técnico Completo', course: '' }], { allowBlank: true, saved })).toBe(
      'Informe o curso ou área de formação.'
    )
    // Edição do perfil: formação toda em branco não trava o salvamento
    expect(educationValidationError([emptyEducation()], { allowBlank: true })).toBe('')
    expect(educationValidationError([{ ...emptyEducation(), institution: 'Escola' }], { allowBlank: true })).toBe(
      'Selecione o nível de escolaridade.'
    )
  })

  it('situação da formação segue o nível; o antigo "Ensino Fundamental" fica sem situação', () => {
    expect(educationStatusFor('Ensino Fundamental Incompleto', 'Concluído')).toBe('Incompleto')
    expect(educationStatusFor('Ensino Médio Completo')).toBe('Concluído')
    expect(educationStatusFor('Técnico em Andamento')).toBe('Em andamento')
    expect(educationStatusFor('Pós-Graduação / MBA', 'Concluído')).toBe('Concluído')
    expect(educationStatusFor('Ensino Fundamental', 'Concluído')).toBe('')
    expect(isIncompleteEducationLevel('Ensino Médio Incompleto')).toBe(true)
    expect(isIncompleteEducationLevel('Ensino Fundamental')).toBe(false)
  })

  it('exibição para o RH', () => {
    expect(describeEducationLevel('')).toBe('Não informada')
    expect(describeEducationLevel(null)).toBe('Não informada')
    expect(describeEducationLevel('Ensino Fundamental Incompleto')).toBe('Ensino Fundamental Incompleto')
    expect(describeEducationLevel('Ensino Fundamental')).toMatch(/completo ou incompleto não informado/)
    expect(describeEducationLevel('Texto livre')).toBe('Texto livre')
  })

  it('filtros do RH: grupos, níveis e equivalentes antigos', () => {
    expect(educationFilterValues('grupo:fundamental')).toEqual([
      'Ensino Fundamental Incompleto',
      'Ensino Fundamental Completo',
      'Ensino Fundamental',
    ])
    expect(educationFilterValues('Ensino Fundamental Completo')).toEqual(['Ensino Fundamental Completo'])
    expect(educationFilterValues('Ensino Fundamental Incompleto')).toEqual(['Ensino Fundamental Incompleto'])
    expect(educationFilterValues('grupo:medio')).toEqual(['Ensino Médio Incompleto', 'Ensino Médio Completo'])
    expect(educationFilterValues('Superior em Andamento')).toEqual(['Superior em Andamento', 'Superior Cursando'])
    expect(educationFilterValues('Pós-Graduação')).toEqual(['Pós-Graduação / MBA', 'Pós-Graduação / Especialização'])
    expect(educationFilterValues('Ensino Médio')).toEqual(['Ensino Médio Incompleto', 'Ensino Médio Completo'])
    expect(educationFilterValues('grupo:inexistente')).toBeNull()
    expect(educationFilterValues('qualquer texto')).toBeNull()
    expect(educationFilterValues('')).toBeNull()
    expect(educationFilterKeywords('grupo:superior')).toEqual(['Superior'])
    expect(educationFilterKeywords('Superior')).toEqual(['Superior'])
    expect(educationFilterKeywords('Superior Completo')).toEqual([])
    expect(educationFilterKeywords('grupo:x')).toEqual([])
  })

  it('sanitizeEducations mantém o nível informado e descarta o que não é texto', () => {
    expect(
      sanitizeEducations([
        { level: ' Ensino Médio Incompleto ', course: '', year: '', status: 'Concluído' },
        { level: { $gt: '' }, course: ['x'], institution: 'Escola' },
        'texto',
        null,
        [1],
      ])
    ).toEqual([
      { level: 'Ensino Médio Incompleto', course: '', institution: '', year: '', status: 'Incompleto' },
      { level: '', course: '', institution: 'Escola', year: '', status: '' },
    ])
    // Formação totalmente em branco é descartada
    expect(sanitizeEducations([{ level: '', course: ' ' }, { level: 'Ensino Médio Completo' }]).map((e) => e.level)).toEqual([
      'Ensino Médio Completo',
    ])
    expect(sanitizeEducations('x')).toEqual([])
    expect(sanitizeEducations(Array.from({ length: 30 }, () => ({ level: 'Superior Completo' })))).toHaveLength(20)
    expect(sanitizeEducations([{ level: 'x'.repeat(500) }])[0].level).toHaveLength(120)
  })
})

describe('formatCandidateProfile — escolaridade preservada', () => {
  const cand = { candidate_id: 1, first_name: 'A', last_name: 'B' }

  it('sem nenhuma formação: devolve formação vazia, sem nível escolhido', () => {
    expect(formatCandidateProfile(cand, {}).educations).toEqual([emptyEducation()])
  })

  it('cadastro só do OpenCATS (sem lista): usa o campo Escolaridade como está', () => {
    const p = formatCandidateProfile(cand, { Escolaridade: 'Ensino Fundamental', Curso: '' })
    expect(p.educations[0].level).toBe('Ensino Fundamental')
    expect(p.educations[0].status).toBe('')
  })

  it('lista corrompida não inventa nível', () => {
    const p = formatCandidateProfile(cand, { 'Formacao Academica': '{quebrado', Escolaridade: 'Ensino Médio Incompleto' })
    expect(p.educations[0].level).toBe('Ensino Médio Incompleto')
    expect(formatCandidateProfile(cand, { 'Formacao Academica': '{quebrado' }).educations[0].level).toBe('')
  })

  it('alteração do RH no OpenCATS vale para a 1ª formação; as demais ficam como estão', () => {
    const p = formatCandidateProfile(cand, {
      Escolaridade: 'Ensino Médio Completo',
      'Formacao Academica': JSON.stringify([
        { level: 'Superior Completo', course: 'Direito' },
        { level: 'Técnico Completo', course: 'Edificações' },
      ]),
    })
    expect(p.educations.map((e) => e.level)).toEqual(['Ensino Médio Completo', 'Técnico Completo'])
    expect(p.educations[0].status).toBe('Concluído')
    expect(p.educations[0].course).toBe('Direito')
  })
})
