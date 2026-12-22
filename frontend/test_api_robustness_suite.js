/**
 * A&L Talent — Suíte de robustez da API (auditoria de regressão)
 *
 * Reproduz defeitos em que uma requisição malformada ou o banco indisponível
 * derrubavam o processo da API (rejeição de handler async sem tratamento no Express 4)
 * ou viravam 500 genérico, e o login que recusava a própria senha com espaço nas pontas.
 *
 * Sobe instâncias PRÓPRIAS da API (portas ROBUSTNESS_PORT e ROBUSTNESS_PORT+1) para que
 * uma queda não afete a API compartilhada dos outros testes:
 *  - instância normal, ligada ao banco de testes;
 *  - instância com banco inacessível (DB_PORT sem servidor).
 * Usa somente dados fictícios (@teste.invalid) e remove o que criou.
 */

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'
import { TEST_DB } from './test_env.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.ROBUSTNESS_PORT || 3025)
const BAD_DB_PORT = PORT + 1
const PROD_PORT = PORT + 2
const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const RUN_ID = Date.now()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function request(base, urlPath, { method = 'GET', headers = {}, body } = {}) {
  try {
    const res = await fetch(`${base}${urlPath}`, { method, headers: { ...BYPASS, ...headers }, body })
    let json = null
    try {
      json = await res.json()
    } catch (_) {}
    return { status: res.status, body: json }
  } catch (err) {
    return { status: 0, error: err.cause?.code || err.message }
  }
}
const json = (data) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
const message = (r) => r.body?.error || r.body?.message || ''

function startApi(port, extraEnv = {}) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.output = ''
  child.stdout.on('data', (chunk) => {
    child.output += chunk
  })
  child.stderr.on('data', (chunk) => {
    child.output += chunk
  })
  return child
}

/** Espera a API responder qualquer status HTTP em /api/health (com banco fora, a saúde responde 5xx) */
async function waitListening(child, base) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break
    const health = await request(base, '/api/health')
    if (health.status) return
    await sleep(500)
  }
  throw new Error(`A API da suíte não subiu (${base}):\n${child.output.slice(-2000)}`)
}

async function stopApi(child) {
  if (!child || child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill()
  await exited
}

async function run() {
  console.log('======================================================================')
  console.log('SUÍTE DE ROBUSTEZ DA API — A&L TALENT')
  console.log('======================================================================\n')

  const results = []
  const check = (name, expected, got) => {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  const base = `http://localhost:${PORT}`
  const badBase = `http://localhost:${BAD_DB_PORT}`
  const api = startApi(PORT)
  const badApi = startApi(BAD_DB_PORT, { DB_PORT: '3399' })
  // Instância em modo produção (segredos aleatórios, sem e-mail real): limites de requisição reais
  const prodBase = `http://localhost:${PROD_PORT}`
  const prodApi = startApi(PROD_PORT, {
    NODE_ENV: 'production',
    SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    ADMIN_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    APP_URL: 'https://localhost.invalid',
    CORS_ORIGIN: 'https://localhost.invalid',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1',
    SMTP_USER: '',
    SMTP_PASS: '',
  })
  const db = await mysql.createConnection(TEST_DB)
  const createdEmails = []
  const alive = async (label, target = base, child = api) => {
    await sleep(300)
    const health = await request(target, '/api/health')
    check(`${label} · API continua no ar`, [true, null], [health.status > 0, child.exitCode])
  }

  try {
    await waitListening(api, base)
    await waitListening(badApi, badBase)
    await waitListening(prodApi, prodBase)

    console.log('--- 1. CAMPOS REPETIDOS OU DE TIPO INESPERADO ---')
    const [jobs] = await db.query(
      "SELECT joborder_id FROM joborder WHERE status = 'Active-Share' OR (public = 1 AND status = 'Active') LIMIT 1"
    )
    const jobId = jobs[0]?.joborder_id || 1
    const dupName = new FormData()
    for (const [k, v] of [
      ['name', 'Fulano'],
      ['name', 'Ficticio'],
      ['email', `rob_${RUN_ID}_1@teste.invalid`],
      ['phone', '11999990000'],
      ['joborder_id', String(jobId)],
      ['consent_lgpd', 'true'],
    ])
      dupName.append(k, v)
    const r1 = await request(base, '/api/apply', { method: 'POST', body: dupName })
    check('/api/apply com "name" repetido · 400', 400, r1.status)
    await alive('/api/apply com "name" repetido')

    const r2 = await request(base, '/api/apply', {
      method: 'POST',
      ...json({ name: ['a'], email: 'x@teste.invalid', phone: '1', joborder_id: jobId, consent_lgpd: true }),
    })
    check('/api/apply com "name" em array (JSON) · 400', 400, r2.status)
    await alive('/api/apply com "name" em array')

    const r3 = await request(base, '/api/apply', {
      method: 'POST',
      ...json({ name: 'Fulano', email: `invalido_${RUN_ID}`, phone: '11999990000', joborder_id: jobId, consent_lgpd: true }),
    })
    check('/api/apply com e-mail inválido · 400', [400, 'E-mail inválido.'], [r3.status, message(r3)])
    const [invalidCreated] = await db.query('SELECT COUNT(*) AS n FROM candidate WHERE email1 = ?', [`invalido_${RUN_ID}`])
    check('/api/apply com e-mail inválido · nenhum cadastro criado', 0, Number(invalidCreated[0].n))

    const r4 = await request(base, '/api/apply', {
      method: 'POST',
      ...json({ name: 'Fulano', email: 'a@teste.invalid', phone: '1', joborder_id: `${jobId}abc`, consent_lgpd: true }),
    })
    check('/api/apply com ID de vaga "12abc" · 400', 400, r4.status)

    const login = await request(base, '/api/talent-pool/login', { method: 'POST', ...json({ email: ['a@b.c'] }) })
    check('/login com e-mail em array · 400', 400, login.status)
    const forgot = await request(base, '/api/talent-pool/forgot-password', {
      method: 'POST',
      ...json({ email: ['a@b.c'] }),
    })
    check('/forgot-password com e-mail em array · 400', 400, forgot.status)
    const firstAccess = await request(base, '/api/talent-pool/first-access', {
      method: 'POST',
      ...json({ email: { x: 1 } }),
    })
    check('/first-access com e-mail em objeto · 400', 400, firstAccess.status)
    const lookup = await request(base, '/api/talent-pool/lookup?email=a@b.c&email=c@d.e')
    check('/lookup com e-mail repetido · 400', 400, lookup.status)
    const reset = await request(base, '/api/talent-pool/reset-password', {
      method: 'POST',
      ...json({ code: '123456', password: ['x'] }),
    })
    check('/reset-password com senha em array · 400', 400, reset.status)

    const dupFirst = new FormData()
    for (const [k, v] of [
      ['first_name', 'A'],
      ['first_name', 'B'],
      ['last_name', 'Teste'],
      ['email', `rob_${RUN_ID}_2@teste.invalid`],
      ['phone', '11999990000'],
      ['consent_lgpd', 'true'],
    ])
      dupFirst.append(k, v)
    const r5 = await request(base, '/api/talent-pool/register', { method: 'POST', body: dupFirst })
    check('/register com "first_name" repetido · 400', 400, r5.status)
    await alive('Entradas de tipo inesperado')

    console.log('--- 2. CORPO JSON INVÁLIDO ---')
    const malformed = await request(base, '/api/talent-pool/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email": ',
    })
    check('JSON malformado · 400 em PT-BR', [400, 'Conteúdo da requisição inválido.'], [malformed.status, message(malformed)])
    const huge = await request(base, '/api/talent-pool/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.c', notes: 'x'.repeat(3 * 1024 * 1024) }),
    })
    check(
      'JSON acima de 2MB · 413 em PT-BR',
      [413, 'O conteúdo enviado excede o tamanho permitido.'],
      [huge.status, message(huge)]
    )

    console.log('--- 3. SENHA COM ESPAÇO NAS PONTAS ---')
    const spacedEmail = `rob_${RUN_ID}_3@teste.invalid`
    createdEmails.push(spacedEmail)
    const spacedPassword = 'SenhaComEspaco1 '
    const reg = new FormData()
    for (const [k, v] of [
      ['first_name', 'Senha'],
      ['last_name', 'Espaco'],
      ['email', spacedEmail],
      ['phone', '11999990000'],
      ['consent_lgpd', 'true'],
      ['password', spacedPassword],
    ])
      reg.append(k, v)
    check('Cadastro com senha terminada em espaço · 200', 200, (await request(base, '/api/talent-pool/register', { method: 'POST', body: reg })).status)
    const exact = await request(base, '/api/talent-pool/login', {
      method: 'POST',
      ...json({ email: spacedEmail, password: spacedPassword }),
    })
    check('Login com a mesma senha (com o espaço) · 200', 200, exact.status)
    const trimmed = await request(base, '/api/talent-pool/login', {
      method: 'POST',
      ...json({ email: spacedEmail, password: spacedPassword.trim() }),
    })
    check('Login com a senha sem o espaço · 200', 200, trimmed.status)
    const wrong = await request(base, '/api/talent-pool/login', {
      method: 'POST',
      ...json({ email: spacedEmail, password: 'SenhaErrada999 ' }),
    })
    check('Senha errada continua recusada · 401', 401, wrong.status)

    console.log('--- 4. BANCO DE DADOS INDISPONÍVEL ---')
    const offline = new FormData()
    for (const [k, v] of [
      ['first_name', 'Banco'],
      ['last_name', 'Fora'],
      ['email', `rob_${RUN_ID}_4@teste.invalid`],
      ['phone', '11999990000'],
      ['consent_lgpd', 'true'],
    ])
      offline.append(k, v)
    const r6 = await request(badBase, '/api/talent-pool/register', { method: 'POST', body: offline })
    check('/register com banco fora · 503', 503, r6.status)
    await alive('/register com banco fora', badBase, badApi)
    const applyOffline = await request(badBase, '/api/apply', {
      method: 'POST',
      ...json({ name: 'Fulano', email: 'a@teste.invalid', phone: '1', joborder_id: 1, consent_lgpd: true }),
    })
    check('/api/apply com banco fora · 503', 503, applyOffline.status)
    const adminLogin = await request(badBase, '/api/admin/login', {
      method: 'POST',
      ...json({ username: 'qualquer', password: 'qualquer' }),
    })
    check('/admin/login com banco fora · resposta 5xx', true, adminLogin.status >= 500)
    await alive('Várias rotas com banco fora', badBase, badApi)

    console.log('--- 5. LIMITES DE REQUISIÇÃO EM MODO PRODUÇÃO ---')
    const prodEmail = `rob_${RUN_ID}_5@teste.invalid`
    const prodPassword = 'SenhaProducao2026!'
    const prodReg = new FormData()
    for (const [k, v] of [
      ['first_name', 'Limite'],
      ['last_name', 'Producao'],
      ['email', prodEmail],
      ['phone', '11999990000'],
      ['consent_lgpd', 'true'],
      ['password', prodPassword],
    ])
      prodReg.append(k, v)
    check('Cadastro na instância de produção · 200', 200, (await request(prodBase, '/api/talent-pool/register', { method: 'POST', body: prodReg })).status)
    const loginStatuses = []
    for (let i = 0; i < 12; i++) {
      const r = await request(prodBase, '/api/talent-pool/login', {
        method: 'POST',
        ...json({ email: prodEmail, password: prodPassword }),
      })
      loginStatuses.push(r.status)
    }
    check('12 logins corretos seguidos não são bloqueados (só falhas contam)', 0, loginStatuses.filter((s) => s !== 200).length)
    let failedLogin429 = false
    for (let i = 0; i < 11; i++) {
      const r = await request(prodBase, '/api/talent-pool/login', {
        method: 'POST',
        ...json({ email: prodEmail, password: 'SenhaErrada000!' }),
      })
      if (r.status === 429) failedLogin429 = true
    }
    check('Senhas erradas em sequência continuam bloqueadas (429)', true, failedLogin429)

    const resetStatuses = []
    for (let i = 0; i < 11; i++) {
      const r = await request(prodBase, '/api/talent-pool/reset-password', {
        method: 'POST',
        ...json({ code: String(100000 + i), password: 'NovaSenha2026!' }),
      })
      resetStatuses.push(r.status)
    }
    check('Códigos de redefinição errados em sequência são bloqueados (429)', true, resetStatuses.includes(429))
    const firstAfterReset = await request(prodBase, '/api/talent-pool/first-access', {
      method: 'POST',
      ...json({ email: `rob_${RUN_ID}_6@teste.invalid` }),
    })
    check('Pedido de código não compartilha a cota das tentativas de código', true, firstAfterReset.status !== 429)
    await alive('Limites em modo produção', prodBase, prodApi)
  } finally {
    await stopApi(api)
    await stopApi(badApi)
    await stopApi(prodApi)
    try {
      const [rows] = await db.query('SELECT candidate_id FROM candidate WHERE email1 LIKE ?', [`rob_${RUN_ID}_%`])
      const ids = rows.map((r) => r.candidate_id)
      if (ids.length) {
        await db.query('DELETE FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [ids])
        for (const table of ['activity', 'candidate_joborder_status_history', 'candidate_joborder']) {
          const column = table === 'activity' ? 'data_item_id' : 'candidate_id'
          await db.query(`DELETE FROM ${table} WHERE ${column} IN (?)`, [ids])
        }
        await db.query('DELETE FROM extra_field WHERE data_item_type = 100 AND data_item_id IN (?)', [ids])
        await db.query('DELETE FROM candidate_auth WHERE candidate_id IN (?)', [ids])
        await db.query('DELETE FROM candidate WHERE candidate_id IN (?)', [ids])
      }
    } catch (cleanErr) {
      console.warn('Aviso de limpeza de teste:', cleanErr.message)
    }
    await db.end()
  }

  console.table(results.map(({ test, status }) => ({ test, status })))
  const failures = results.filter((r) => r.status !== 'APROVADO')
  for (const { test, esperado, obtido } of failures) {
    console.log(`FALHA: ${test}\n  esperado: ${JSON.stringify(esperado)}\n  obtido:   ${JSON.stringify(obtido)}`)
  }
  console.log(`\n${results.length - failures.length}/${results.length} aprovados`)
  if (failures.length) process.exit(1)
}

run().catch((err) => {
  console.error('❌ Erro fatal na suíte de robustez da API:', err)
  process.exit(1)
})
