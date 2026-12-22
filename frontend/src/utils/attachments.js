/**
 * Escolhe o currículo do candidato entre os anexos.
 * A foto de perfil também é um anexo: nunca deve ser oferecida como currículo.
 * Retorna { id, filename } ou null.
 */
export function pickResumeAttachment(c = {}) {
  const atts = Array.isArray(c.attachments) ? c.attachments : []
  if (c.resume_attachment_id) {
    return { id: c.resume_attachment_id, filename: c.resume_filename || 'Currículo do Candidato' }
  }
  const isImage = (a) => String(a?.content_type || '').startsWith('image/') || a?.title === 'Foto de Perfil'
  const resume = atts.find((a) => Number(a.resume) === 1) || atts.find((a) => !isImage(a))
  if (resume) {
    return { id: resume.attachment_id, filename: resume.original_filename || 'Documento do Candidato' }
  }
  if (c.attachment_id) {
    return { id: c.attachment_id, filename: c.original_filename || 'Documento do Candidato' }
  }
  return null
}
