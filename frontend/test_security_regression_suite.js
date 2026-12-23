/**
 * A&L Talent — Suíte de Regressão de Segurança
 *
 * Cobre as falhas corrigidas na homologação final:
 *  - ID de vaga estrito na rota pública (base do XSS por URL)
 *  - Candidatura pública sem login não altera cadastro nem currículo de terceiros
 *  - Arquivo enviado e não gravado é removido do disco
 *  - Recrutador só move candidatos das próprias vagas; etapa fora do pipeline é recusada
 *  - Sessão do candidato encerrada por troca de senha e por cadastro inativo
 *  - Anexo de outro tipo de registro do OpenCATS não é tratado como do candidato
 *  - Token do RH na URL (?token=) não é aceito
 *  - Produção recusa os segredos de exemplo dos arquivos .env.*.example
 *
 * Requer a API em API_URL com NODE_ENV=test e o banco de testes descartável.
 * Usa só dados fictícios e remove o que cria.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import { hashPassword } from './server/auth/password.js'
import { API_URL, TEST_DB } from './test_env.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RUN_ID = Date.now()
const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const PASSWORD = 'senhaTeste123'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function call(urlPath, { method = 'GET', token, json, form, headers = {} } = {}) {
  const init = { method, headers: { ...BYPASS, ...headers } }
  if (token) init.headers.Authorization = `Bearer ${token}`
  if (json) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(json)
  }
  if (form) init.body = form
  const res = await fetch(`${API_URL}${urlPath}`, init)
  let body = null
  try {
    body = await res.json()
  } catch (_) {}
  return { status: res.status, body }
}

/** PDF mínimo válido (assinatura %PDF) para os envios de currículo */
const pdf = (label) => new Blob([`%PDF-1.4\n% ${label}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`], { type: 'application/pdf' })

function applyForm(fields, fileLabel) {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value))
  if (fileLabel) form.append('resume', pdf(fileLabel), `${fileLabel}.pdf`)
  return form
}

const countUploads = () =>
  process.env.UPLOAD_PATH && fs.existsSync(process.env.UPLOAD_PATH) ? fs.readdirSync(process.env.UPLOAD_PATH).length : null

/**
 * A API responde antes de terminar de apagar o arquivo recusado (o unlink roda no finally do
 * handler). Espera até 3 s a contagem voltar ao valor esperado; a verificação continua exata.
 */
async function settledUploads(expected) {
  let count = countUploads()
  for (let i = 0; i < 30 && count !== expected; i++) {
    await sleep(100)
    count = countUploads()
  }
  return count
}

async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DE REGRESSÃO DE SEGURANÇA — A&L TALENT (${API_URL})`)
  console.log('======================================================================\n')

  const results = []
  const check = (name, expected, got) => {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  const db = await mysql.createConnection(TEST_DB)
  const created = { users: [], jobs: [], candidates: [], attachments: [] }

  const createUser = async (label, level) => {
    const userName = `seg_${label}_${RUN_ID}`
    const [res] = await db.query(
      `INSERT INTO user (user_name, first_name, last_name, password, access_level, can_change_password, is_test_user, is_active)
       VALUES (?, 'Seg', ?, ?, ?, 1, 1, 1)`,
      [userName, label, await bcrypt.hash(PASSWORD, 10), level]
    )
    created.users.push(res.insertId)
    const login = await call('/api/admin/login', { method: 'POST', json: { username: userName, password: PASSWORD } })
    if (!login.body?.token) throw new Error(`Login de ${label} falhou (HTTP ${login.status})`)
    return { id: res.insertId, token: login.body.token }
  }
  const createJob = async (title, fields = {}) => {
    const [res] = await db.query('INSERT INTO joborder SET ?, date_created = NOW(), date_modified = NOW()', [
      { title: `SEG ${RUN_ID} ${title}`, description: 'Vaga fictícia', status: 'Active-Share', public: 1, company_id: 2, ...fields },
    ])
    created.jobs.push(res.insertId)
    return res.insertId
  }
  const findCandidate = async (email) =>
    (await db.query('SELECT candidate_id, phone_cell, city FROM candidate WHERE email1 = ?', [email]))[0][0]
  const resumes = async (candidateId) =>
    (
      await db.query(
        'SELECT attachment_id, original_filename FROM attachment WHERE data_item_type = 100 AND data_item_id = ? AND resume = 1',
        [candidateId]
      )
    )[0]

  try {
    console.log('--- 1. ID DE VAGA NA ROTA PÚBLICA ---')
    const openJob = await createJob('aberta')
    const secondJob = await createJob('segunda')
    check('GET /api/jobs/:id numérico · 200', 200, (await call(`/api/jobs/${openJob}`)).status)
    check('GET /api/jobs/:id com sufixo ("12abc") · 400', 400, (await call(`/api/jobs/${openJob}abc`)).status)
    check(
      'GET /api/jobs/:id com marcação HTML · 400',
      400,
      (await call(`/api/jobs/${openJob}${encodeURIComponent('"><img src=x onerror=alert(1)>')}`)).status
    )

    console.log('--- 2. CANDIDATURA PÚBLICA SEM LOGIN ---')
    const victimEmail = `seg.vitima.${RUN_ID}@example.com`
    const baseFields = { name: 'Vitima Ficticia', email: victimEmail, consent_lgpd: 'true' }
    const first = await call('/api/apply', {
      method: 'POST',
      form: applyForm({ ...baseFields, phone: '94911110000', city: 'Parauapebas', state: 'PA', joborder_id: openJob }, 'original'),
    })
    check('Primeira candidatura (cadastro novo) · 201', 201, first.status)
    const victim = await findCandidate(victimEmail)
    if (victim) created.candidates.push(victim.candidate_id)
    const resumesBefore = await resumes(victim?.candidate_id)

    const uploadsBefore = countUploads()
    const second = await call('/api/apply', {
      method: 'POST',
      form: applyForm(
        { ...baseFields, phone: '94922229999', city: 'Cidade do Atacante', state: 'SP', joborder_id: secondJob },
        'atacante'
      ),
    })
    check('Mesmo e-mail em outra vaga · 201 (recurso preservado)', 201, second.status)
    const victimAfter = await findCandidate(victimEmail)
    check('Telefone e cidade do cadastro existente não mudam', [victim?.phone_cell, victim?.city], [
      victimAfter?.phone_cell,
      victimAfter?.city,
    ])
    check('Currículo do cadastro existente não é substituído', resumesBefore, await resumes(victim?.candidate_id))
    if (uploadsBefore !== null) check('Arquivo não gravado é removido do disco', uploadsBefore, await settledUploads(uploadsBefore))
    const [apps] = await db.query('SELECT joborder_id FROM candidate_joborder WHERE candidate_id = ? ORDER BY joborder_id', [
      victim?.candidate_id,
    ])
    check('As duas candidaturas ficam registradas no mesmo cadastro', [openJob, secondJob], apps.map((a) => a.joborder_id))

    const closedJob = await createJob('encerrada', { status: 'Closed', public: 1 })
    const uploadsBeforeClosed = countUploads()
    const closed = await call('/api/apply', {
      method: 'POST',
      form: applyForm({ ...baseFields, phone: '94911110000', joborder_id: closedJob }, 'fechada'),
    })
    check('Candidatura em vaga encerrada · 409', 409, closed.status)
    if (uploadsBeforeClosed !== null)
      check('Arquivo da candidatura recusada é removido do disco', uploadsBeforeClosed, await settledUploads(uploadsBeforeClosed))

    console.log('--- 3. ESCOPO DO RECRUTADOR NO PIPELINE ---')
    const admin = await createUser('admin', 500)
    const recA = await createUser('recA', 200)
    const recB = await createUser('recB', 200)
    const jobB = await createJob('do recrutador B', { recruiter: recB.id })
    await db.query(
      `INSERT INTO candidate_joborder (candidate_id, joborder_id, status, date_created, date_modified) VALUES (?, ?, 100, NOW(), NOW())`,
      [victim?.candidate_id, jobB]
    )
    const move = (token, status) =>
      call(`/api/admin/candidates/${victim?.candidate_id}/jobs/${jobB}/status`, { method: 'PATCH', token, json: { status } })
    check('Recrutador A não move candidato da vaga do recrutador B · 403', 403, (await move(recA.token, 700)).status)
    const [[stillNew]] = await db.query('SELECT status FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?', [
      victim?.candidate_id,
      jobB,
    ])
    check('Etapa não muda após a recusa', 100, stillNew.status)
    check('Recrutador B move candidato da própria vaga · 200', 200, (await move(recB.token, 300)).status)
    check('Administrador move candidato de qualquer vaga · 200', 200, (await move(admin.token, 500)).status)
    check('Etapa fora do pipeline · 400', 400, (await move(admin.token, 99999)).status)

    console.log('--- 4. TOKEN DO RH NA URL ---')
    check('?token= não autentica rota do RH · 401', 401, (await call(`/api/admin/stats?token=${encodeURIComponent(admin.token)}`)).status)
    check('Cabeçalho Authorization continua funcionando · 200', 200, (await call('/api/admin/stats', { token: admin.token })).status)

    console.log('--- 5. SESSÃO DO CANDIDATO ---')
    const candEmail = `seg.candidato.${RUN_ID}@example.com`
    const [candIns] = await db.query(
      `INSERT INTO candidate (first_name, last_name, email1, is_active, date_created, date_modified) VALUES ('Seg', 'Candidato', ?, 1, NOW(), NOW())`,
      [candEmail]
    )
    const candId = candIns.insertId
    created.candidates.push(candId)
    await db.query(
      'INSERT INTO candidate_auth (candidate_id, password_hash, failed_attempts, created_at, updated_at) VALUES (?, ?, 0, NOW(), NOW())',
      [candId, hashPassword(PASSWORD)]
    )
    const loginCand = () => call('/api/talent-pool/login', { method: 'POST', json: { email: candEmail, password: PASSWORD } })
    const t1 = (await loginCand()).body?.token
    check('Sessão do candidato válida · 200', 200, (await call('/api/talent-pool/me', { token: t1 })).status)
    await sleep(6500) // passa da margem de relógio de 5 s usada na comparação
    const changed = await call('/api/talent-pool/set-password', {
      method: 'POST',
      token: t1,
      json: { email: candEmail, password: 'novaSenhaSegura456', current_password: PASSWORD },
    })
    check('Troca de senha · 200', 200, changed.status)
    check('Token anterior à troca de senha é recusado · 401', 401, (await call('/api/talent-pool/me', { token: t1 })).status)
    check('Token emitido na troca de senha funciona · 200', 200, (await call('/api/talent-pool/me', { token: changed.body?.token })).status)
    const revokedRegister = await call('/api/talent-pool/register', {
      method: 'POST',
      token: t1,
      form: applyForm({ first_name: 'Seg', last_name: 'Candidato', email: candEmail, phone: '11900000000', consent_lgpd: 'true' }),
    })
    check('Atualização de cadastro com sessão encerrada pede novo login · 401 (não 409)', 401, revokedRegister.status)
    await db.query('UPDATE candidate SET is_active = 0 WHERE candidate_id = ?', [candId])
    check('Cadastro inativo perde a sessão · 401', 401, (await call('/api/talent-pool/me', { token: changed.body?.token })).status)
    await db.query('UPDATE candidate SET is_active = 1 WHERE candidate_id = ?', [candId])

    console.log('--- 6. ANEXOS DE OUTROS REGISTROS DO OPENCATS ---')
    const [foreign] = await db.query(
      `INSERT INTO attachment (data_item_type, data_item_id, title, original_filename, stored_filename, content_type, resume, file_size_kb, md5_sum, md5_sum_text, date_created, date_modified)
       VALUES (200, ?, 'Contrato da empresa', 'contrato.pdf', 'seg_inexistente.pdf', 'application/pdf', 0, 1, '', '', NOW(), NOW())`,
      [candId]
    )
    created.attachments.push(foreign.insertId)
    const t3 = (await call('/api/talent-pool/login', { method: 'POST', json: { email: candEmail, password: 'novaSenhaSegura456' } }))
      .body?.token
    check(
      'Candidato não obtém link de anexo de empresa com o mesmo número · 403',
      403,
      (await call(`/api/attachments/${foreign.insertId}/download-token`, { method: 'POST', token: t3 })).status
    )

    console.log('--- 6b. RELÓGIO DO BANCO: CÓDIGO DE REDEFINIÇÃO E BLOQUEIO ---')
    // Em produção o MariaDB roda em America/Sao_Paulo e a API grava datas em UTC:
    // prazos e bloqueios precisam ser calculados só pelo relógio do banco.
    const forgot = await call('/api/talent-pool/forgot-password', { method: 'POST', json: { email: candEmail } })
    const [[resetRow]] = await db.query(
      'SELECT TIMESTAMPDIFF(MINUTE, NOW(), reset_token_expires_at) AS minutes FROM candidate_auth WHERE candidate_id = ?',
      [candId]
    )
    check('Código de redefinição vale 15 minutos (no fuso do banco)', [200, true], [
      forgot.status,
      resetRow.minutes >= 14 && resetRow.minutes <= 15,
    ])

    const wrongLogin = () => call('/api/talent-pool/login', { method: 'POST', json: { email: candEmail, password: 'senhaErrada000' } })
    for (let i = 0; i < 5; i++) await wrongLogin()
    const lockedLogin = await call('/api/talent-pool/login', {
      method: 'POST',
      json: { email: candEmail, password: 'novaSenhaSegura456' },
    })
    check('5 senhas erradas bloqueiam a conta, mesmo com a senha certa depois · 423', 423, lockedLogin.status)
    await db.query('UPDATE candidate_auth SET locked_until = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE candidate_id = ?', [
      candId,
    ])
    await wrongLogin()
    const [[afterExpiry]] = await db.query('SELECT failed_attempts, locked_until FROM candidate_auth WHERE candidate_id = ?', [
      candId,
    ])
    check('Bloqueio vencido zera a contagem (1 erro novo não rebloqueia)', [1, null], [
      afterExpiry.failed_attempts,
      afterExpiry.locked_until,
    ])
    check(
      'Senha certa entra após o bloqueio vencer · 200',
      200,
      (await call('/api/talent-pool/login', { method: 'POST', json: { email: candEmail, password: 'novaSenhaSegura456' } }))
        .status
    )

    console.log('--- 7. SEGREDOS DE EXEMPLO EM PRODUÇÃO ---')
    const exitCode = await new Promise((resolve) => {
      const child = spawn(process.execPath, ['server/index.js'], {
        cwd: __dirname,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          PORT: '3029',
          APP_URL: 'https://exemplo.test',
          SESSION_SECRET: 'COLE_AQUI_A_CHAVE_HEX_GERADA_COM_OPENSSL_PARA_CANDIDATOS',
          ADMIN_SESSION_SECRET: 'COLE_AQUI_A_CHAVE_HEX_GERADA_COM_OPENSSL_PARA_RH',
        },
        stdio: 'ignore',
      })
      const timer = setTimeout(() => {
        child.kill()
        resolve('não encerrou')
      }, 15000)
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code)
      })
    })
    check('API em produção recusa segredo de exemplo (encerra com código 1)', 1, exitCode)
  } finally {
    const ids = (list) => (list.length ? list : [0])
    try {
      await db.query('DELETE FROM attachment WHERE attachment_id IN (?)', [ids(created.attachments)])
      await db.query('DELETE FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [ids(created.candidates)])
      for (const table of ['activity', 'candidate_joborder_status_history', 'candidate_joborder']) {
        const column = table === 'activity' ? 'data_item_id' : 'candidate_id'
        await db.query(`DELETE FROM ${table} WHERE ${column} IN (?)`, [ids(created.candidates)])
      }
      await db.query('DELETE FROM extra_field WHERE data_item_type = 100 AND data_item_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM candidate_auth WHERE candidate_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM candidate WHERE candidate_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM joborder WHERE joborder_id IN (?)', [ids(created.jobs)])
      await db.query('DELETE FROM ael_admin_session_revocation WHERE user_id IN (?)', [ids(created.users)])
      await db.query('DELETE FROM user WHERE user_id IN (?)', [ids(created.users)])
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
  console.error('❌ Erro fatal na suíte de regressão de segurança:', err)
  process.exit(1)
})
