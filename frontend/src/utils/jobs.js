/**
 * A&L Talent — Regras compartilhadas de vagas no frontend
 */

/**
 * Valida o ID de vaga vindo da URL (hash). Só aceita inteiros positivos em
 * dígitos: qualquer outro valor (ex.: texto com aspas ou tags) é recusado antes
 * de chegar a uma requisição ou ao HTML da tela.
 *
 * @returns {string|null} o ID normalizado ou null quando inválido
 */
export function parseJobId(raw) {
  if (typeof raw === 'number') raw = String(raw)
  if (typeof raw !== 'string' || !/^\d{1,10}$/.test(raw)) return null
  const n = Number(raw)
  return n > 0 && Number.isSafeInteger(n) ? String(n) : null
}

const isTruthyFlag = (value) => value === true || Number(value) === 1

/**
 * Indica se a vaga aparece no portal público. Usa `is_published` calculado pelo
 * servidor quando disponível; senão aplica a mesma regra do servidor:
 * sem ocultação administrativa do OpenCATS, e Active-Share ou Active com "public" marcado.
 */
export function isJobPublished(job) {
  if (!job) return false
  if (job.is_published !== undefined && job.is_published !== null) return isTruthyFlag(job.is_published)
  if (isTruthyFlag(job.is_admin_hidden)) return false
  if (job.status === 'Active-Share') return true
  return job.status === 'Active' && isTruthyFlag(job.public)
}
