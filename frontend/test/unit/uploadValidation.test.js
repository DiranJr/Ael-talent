import { describe, expect, it } from 'vitest'
import { validateResumeFile } from '../../src/utils/uploadValidation.js'

const MB = 1024 * 1024
const f = (name, size) => ({ name, size })

describe('validateResumeFile', () => {
  it('aceita ausência de currículo', () => {
    expect(validateResumeFile(null)).toBeNull()
  })
  it('aceita PDF, DOC e DOCX dentro do limite', () => {
    for (const n of ['cv.pdf', 'cv.DOC', 'cv.docx']) expect(validateResumeFile(f(n, MB))).toBeNull()
  })
  it('recusa extensão não permitida', () => {
    expect(validateResumeFile(f('cv.png', MB))).toMatch(/PDF, DOC ou DOCX/)
    expect(validateResumeFile(f('cv.pdf.exe', MB))).toMatch(/PDF, DOC ou DOCX/)
  })
  it('recusa currículo acima de 5MB', () => {
    expect(validateResumeFile(f('cv.pdf', 5 * MB + 1))).toMatch(/5MB/)
  })
  it('recusa arquivo vazio', () => {
    expect(validateResumeFile(f('cv.pdf', 0))).toMatch(/vazio/)
  })
  it('recusa foto + currículo acima de 9,5MB e aceita no limite', () => {
    expect(validateResumeFile(f('cv.pdf', 4.9 * MB), f('p.jpg', 4.9 * MB))).toMatch(/9,5MB/)
    expect(validateResumeFile(f('cv.pdf', 4.75 * MB), f('p.jpg', 4.75 * MB))).toBeNull()
  })
})
