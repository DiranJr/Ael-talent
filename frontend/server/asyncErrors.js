/**
 * A&L Talent — Erros de handlers assíncronos
 *
 * O Express 4 não captura a rejeição de um handler `async`: o erro vira
 * unhandledRejection e o Node encerra o processo, derrubando todas as requisições
 * em andamento (uma única requisição malformada bastava para tirar a API do ar).
 *
 * installAsyncErrorHandling percorre a pilha de rotas já registrada e faz cada
 * handler encaminhar a rejeição para next(err), ou seja, para o tratador de erros
 * centralizado do server/index.js, que responde em PT-BR sem expor detalhes.
 */

function wrapHandler(fn) {
  // Tratadores de erro (4 argumentos) e handlers já ajustados ficam como estão
  if (typeof fn !== 'function' || fn.length === 4 || fn.__aelAsyncSafe) return fn
  const wrapped = function asyncSafeHandler(req, res, next) {
    const result = fn.call(this, req, res, next)
    if (result && typeof result.then === 'function') {
      result.then(undefined, (err) => next(err || new Error('Falha sem detalhes no processamento da requisição.')))
    }
    return result
  }
  wrapped.__aelAsyncSafe = true
  return wrapped
}

/** @param {any[]} stack pilha de camadas do router do Express 4 (app._router.stack) */
export function installAsyncErrorHandling(stack = []) {
  for (const layer of stack) {
    if (layer.route) {
      for (const routeLayer of layer.route.stack) routeLayer.handle = wrapHandler(routeLayer.handle)
    } else if (Array.isArray(layer.handle?.stack)) {
      // Router montado com app.use('/api/...', router)
      installAsyncErrorHandling(layer.handle.stack)
    } else {
      layer.handle = wrapHandler(layer.handle)
    }
  }
}

/** Códigos de erro do mysql2/Node que indicam banco indisponível (não é falha da requisição) */
export const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'PROTOCOL_CONNECTION_LOST',
  'ER_CON_COUNT_ERROR',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
])

/**
 * Erro de conexão com o banco (mysql2), e não de rede do próprio cliente: ECONNRESET/ETIMEDOUT
 * também acontecem quando o celular do candidato aborta um upload, e isso não é banco fora do ar.
 * O mysql2 marca falhas de conexão com fatal = true e erros do servidor com sqlState.
 */
export function isDbUnavailableError(err) {
  if (!err || !DB_UNAVAILABLE_CODES.has(err.code)) return false
  return (
    err.fatal === true ||
    Boolean(err.sqlState) ||
    String(err.code).startsWith('ER_') ||
    err.code === 'PROTOCOL_CONNECTION_LOST'
  )
}
