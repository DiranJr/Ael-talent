/**
 * Validação de arquivos no navegador, antes do envio.
 * Espelha as regras do servidor (server/upload.js) para dar retorno imediato ao candidato;
 * o servidor continua validando extensão, MIME, assinatura e tamanho.
 */

export const MAX_FILE_BYTES = 5 * 1024 * 1024
// Margem abaixo do client_max_body_size do Nginx (10M) para foto + currículo + campos do formulário
export const MAX_REGISTRATION_FILES_BYTES = 9.5 * 1024 * 1024

const RESUME_EXTENSIONS = ['.pdf', '.doc', '.docx']

function extensionOf(name) {
  const n = String(name || '').toLowerCase()
  const i = n.lastIndexOf('.')
  return i >= 0 ? n.slice(i) : ''
}

/** Retorna uma mensagem de erro ou null quando o currículo pode ser enviado. */
export function validateResumeFile(resume, photo = null) {
  if (!resume) return null
  if (!RESUME_EXTENSIONS.includes(extensionOf(resume.name))) {
    return 'O currículo deve ser um arquivo PDF, DOC ou DOCX.'
  }
  if (resume.size > MAX_FILE_BYTES) {
    return 'O currículo deve ter no máximo 5MB.'
  }
  if (resume.size === 0) {
    return 'O arquivo do currículo está vazio.'
  }
  const total = resume.size + (photo?.size || 0)
  if (total > MAX_REGISTRATION_FILES_BYTES) {
    return 'A foto e o currículo juntos devem ter no máximo 9,5MB. Envie arquivos menores.'
  }
  return null
}
