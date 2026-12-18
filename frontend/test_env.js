/**
 * A&L Talent — Configuração compartilhada das suítes de integração (test_*.js)
 *
 * Os valores vêm do ambiente, com os padrões do ambiente local de desenvolvimento.
 * No CI: API_URL, DB_HOST, DB_PORT, DB_USER, DB_PASS e DB_NAME apontam para o
 * banco descartável criado no próprio job (ver .github/workflows/ci.yml).
 * Nunca aponte estas suítes para o banco de produção: elas criam e removem dados.
 */

export const API_URL = (process.env.API_URL || 'http://localhost:3001').replace(/\/+$/, '')

const apiUrl = new URL(API_URL)
export const API_HOST = apiUrl.hostname
export const API_PORT = Number(apiUrl.port || (apiUrl.protocol === 'https:' ? 443 : 80))

export const TEST_DB = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'ael_dev',
  password: process.env.DB_PASS || 'ael_dev_2024',
  database: process.env.DB_NAME || 'cats',
}
