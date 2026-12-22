import { describe, expect, it } from 'vitest'
import { pickResumeAttachment } from '../../src/utils/attachments.js'

const photo = { attachment_id: 10, title: 'Foto de Perfil', content_type: 'image/jpeg', resume: 0, original_filename: 'eu.jpg' }
const cv = { attachment_id: 9, title: 'Currículo', content_type: 'application/pdf', resume: 1, original_filename: 'cv.pdf' }

describe('pickResumeAttachment', () => {
  it('usa o currículo indicado pela API', () => {
    expect(pickResumeAttachment({ resume_attachment_id: 9, resume_filename: 'cv.pdf', attachments: [photo, cv] })).toEqual({
      id: 9,
      filename: 'cv.pdf',
    })
  })
  it('não oferece a foto como currículo quando ela vem primeiro', () => {
    expect(pickResumeAttachment({ attachments: [photo, cv] })?.id).toBe(9)
  })
  it('retorna null quando só há foto', () => {
    expect(pickResumeAttachment({ attachments: [photo] })).toBeNull()
  })
  it('aceita documento sem a marca de currículo (anexo do OpenCATS)', () => {
    expect(pickResumeAttachment({ attachments: [photo, { attachment_id: 5, content_type: 'application/msword', resume: 0 }] })?.id).toBe(5)
  })
})
