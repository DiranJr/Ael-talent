/**
 * A&L Talent — Suíte de Revogação de Sessões do RH
 *
 * Prova que um token encerrado por logout continua recusado depois de a API
 * reiniciar (lista persistida na tabela ael_admin_session_revocation, migração 006),
 * e cobre abas simultâneas, troca de usuário, sessão expirada e conta desativada.
 *
 * Sobe uma instância própria da API (porta SESSION_SUITE_PORT, padrão 3021) com o
 * mesmo ambiente desta execução, para poder reiniciá-la de verdade. Também usa a
 * API principal (API_URL), um processo que nunca viu o logout na memória.
 * Requer NODE_ENV=test e o banco de testes descartável. Remove o que cria.
 */

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import { API_URL, TEST_DB } from './test_env.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RUN_ID = Date.now()
const PASSWORD = 'senhaTeste123'
const CHILD_PORT = Number(process.env.SESSION_SUITE_PORT || 3021)
const CHILD_URL = `http://localhost:${CHILD_PORT}`
const ADMIN_SECRET = process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || 'ael_talent_admin_secret_2024'

function request(baseUrl, urlPath, { method = 'GET', token, body } = {}) {
  const headers = { 'x-test-bypass': 'ael-test-suite' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (body) headers['Content-Type'] = 'application/json'
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(`${baseUrl}${urlPath}`), { method, headers }, (res) => {
      let data = ''
      res.on('data', (chunk) => {
        data += chunk
      })
      res.on('end', () => {
        let parsed = data
        try {
          parsed = JSON.parse(data)
        } catch (_) {}
        resolve({ status: res.statusCode, body: parsed })
      })
    })
    req.on('error', reject)
    if (body) req.write(JSON.stringify(body))
    req.end()
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Sobe uma API própria e espera o healthcheck responder */
async function startApi() {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(CHILD_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += chunk
  })
  child.stderr.on('data', (chunk) => {
    output += chunk
  })
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break
    try {
      const health = await request(CHILD_URL, '/api/health')
      if (health.status === 200) return child
    } catch (_) {}
    await sleep(500)
  }
  child.kill()
  throw new Error(`A API da suíte não subiu na porta ${CHILD_PORT}:\n${output.slice(-2000)}`)
}

async function stopApi(child) {
  if (!child || child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill()
  await exited
}

/** Token assinado com a chave do RH, com payload controlado (para simular expiração) */
function forgeAdminToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(data).digest('base64url')
  return `${data}.${sig}`
}

async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DE REVOGAÇÃO DE SESSÕES DO RH — API própria em ${CHILD_URL}`)
  console.log('======================================================================\n')

  const results = []
  const check = (name, expected, got) => {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  const db = await mysql.createConnection(TEST_DB)
  const userIds = []
  let child

  async function createUser(label, accessLevel) {
    const [res] = await db.query(
      `INSERT INTO user (user_name, first_name, last_name, password, access_level, can_change_password, is_test_user, is_active)
       VALUES (?, 'Sessao', ?, ?, ?, 1, 1, 1)`,
      [`sessao_${label}_${RUN_ID}`, label, await bcrypt.hash(PASSWORD, 10), accessLevel]
    )
    userIds.push(res.insertId)
    return { id: res.insertId, username: `sessao_${label}_${RUN_ID}` }
  }

  async function login(user, baseUrl = CHILD_URL) {
    const res = await request(baseUrl, '/api/admin/login', {
      method: 'POST',
      body: { username: user.username, password: PASSWORD },
    })
    if (!res.body?.token) throw new Error(`Login de ${user.username} falhou (HTTP ${res.status}).`)
    return res.body.token
  }

  const statsStatus = async (token, baseUrl = CHILD_URL) => (await request(baseUrl, '/api/admin/stats', { token })).status
  const logout = async (token) => (await request(CHILD_URL, '/api/admin/logout', { method: 'POST', token })).status
  const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

  try {
    const rh = await createUser('rh', 500)
    const recruiter = await createUser('rec', 200)
    const disabled = await createUser('desativado', 200)

    child = await startApi()

    // 1. Logout seguido de reutilização do token
    const t1 = await login(rh)
    check('1. Token válido antes do logout', 200, await statsStatus(t1))
    const [tabA, tabB] = await Promise.all([statsStatus(t1), statsStatus(t1)])
    check('2. Duas abas com a mesma sessão (requisições simultâneas)', [200, 200], [tabA, tabB])
    check('3. Logout responde 200', 200, await logout(t1))
    check('4. Token reutilizado após logout é recusado', 401, await statsStatus(t1))
    check('5. As duas abas perdem a sessão após o logout', [401, 401], [
      await statsStatus(t1),
      await statsStatus(t1),
    ])

    const [rows] = await db.query('SELECT token_hash, user_id FROM ael_admin_session_revocation WHERE user_id = ?', [
      rh.id,
    ])
    check('6. Banco guarda só o hash SHA-256 do token encerrado', [sha256(t1), rh.id], [rows[0]?.token_hash, rows[0]?.user_id])
    check(
      '7. Token encerrado recusado por outro processo da API (sem memória do logout)',
      401,
      await statsStatus(t1, API_URL)
    )

    // 2. Reinicialização da API após o logout
    await stopApi(child)
    child = await startApi()
    check('8. Token encerrado continua recusado após reiniciar a API', 401, await statsStatus(t1))
    check('9. Logout repetido com token encerrado é recusado', 401, await logout(t1))
    check('10. Download de currículo recusado com token encerrado', 401, (await request(CHILD_URL, '/api/admin/attachments/1/download-token', { method: 'POST', token: t1 })).status)

    // 3. Sessões simultâneas e troca de usuário no mesmo navegador
    const t2 = await login(rh)
    const t3 = await login(rh)
    check('11. Novo login após logout funciona', 200, await statsStatus(t2))
    check('12. Logout de uma sessão não derruba outra sessão do mesmo usuário', [200, 401, 200], [
      await logout(t2),
      await statsStatus(t2),
      await statsStatus(t3),
    ])
    check('13. Troca de usuário: logout do RH', 200, await logout(t3))
    const t4 = await login(recruiter)
    check('14. Troca de usuário: recrutador entra; sessões do RH seguem recusadas', [200, 401, 401], [
      await statsStatus(t4),
      await statsStatus(t3),
      await statsStatus(t1),
    ])
    check('15. Recrutador não acessa rota de Super Admin', 403, (await request(CHILD_URL, '/api/admin/users', { token: t4 })).status)

    // 4. Sessão expirada
    const [rhRow] = await db.query('SELECT access_level, credentials_changed_at FROM user WHERE user_id = ?', [rh.id])
    const changedAt = rhRow[0].credentials_changed_at ? new Date(rhRow[0].credentials_changed_at).getTime() : 0
    const expired = forgeAdminToken({
      user_id: rh.id,
      user_name: rh.username,
      access_level: rhRow[0].access_level,
      credentials_changed_at: changedAt,
      jti: crypto.randomUUID(),
      exp: Date.now() - 1000,
    })
    check('16. Token expirado é recusado', 401, await statsStatus(expired))

    // 5. Usuário desativado
    const t5 = await login(disabled)
    check('17. Conta ativa acessa o painel', 200, await statsStatus(t5))
    await db.query('UPDATE user SET is_active = 0 WHERE user_id = ?', [disabled.id])
    check('18. Conta desativada perde a sessão aberta', 401, await statsStatus(t5))
    const relogin = await request(CHILD_URL, '/api/admin/login', {
      method: 'POST',
      body: { username: disabled.username, password: PASSWORD },
    })
    check('19. Conta desativada não consegue novo login', true, relogin.status >= 400 && !relogin.body?.token)

    // 6. Migração 006 ausente: painel recusa (503) em vez de aceitar tokens encerrados
    await db.query('RENAME TABLE ael_admin_session_revocation TO ael_admin_session_revocation_suite_bak')
    try {
      check('20. Sem a migração 006, o painel responde 503', 503, await statsStatus(t4))
      check('21. Sem a migração 006, o portal público segue no ar', 200, (await request(CHILD_URL, '/api/jobs')).status)
    } finally {
      await db.query('RENAME TABLE ael_admin_session_revocation_suite_bak TO ael_admin_session_revocation')
    }
    check('22. Com a tabela de volta, a sessão válida funciona', 200, await statsStatus(t4))
    await logout(t4)
  } finally {
    await stopApi(child)
    if (userIds.length) {
      await db.query('DELETE FROM ael_admin_session_revocation WHERE user_id IN (?)', [userIds]).catch(() => {})
      await db.query('DELETE FROM user WHERE user_id IN (?)', [userIds])
    }
    await db.end()
  }

  console.table(results)
  const failures = results.filter((r) => r.status !== 'APROVADO')
  console.log(`\n${results.length - failures.length}/${results.length} aprovados`)
  if (failures.length) process.exit(1)
}

run().catch((err) => {
  console.error('❌ Erro fatal na suíte de revogação de sessões:', err)
  process.exit(1)
})
