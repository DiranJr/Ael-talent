/**
 * A&L Talent — Matriz de Testes de Autorização
 *
 * Valida, endpoint a endpoint, que cada perfil (Visitante, Candidato, RH/Recrutador,
 * Administrador, Super Administrador) só acessa exatamente o que deveria — nunca
 * confiando na ocultação de botões no frontend, sempre validando o backend.
 *
 * Requer a API rodando em http://localhost:3001 (NODE_ENV=development) e o banco
 * de desenvolvimento local acessível. Cria e remove suas próprias massas de teste.
 */

import crypto from 'crypto'
import mysql from 'mysql2/promise'
import bcrypt from 'bcryptjs'
import http from 'http'

const BASE_URL = 'http://localhost:3001'
const EMAIL_TAG = 'authzmatrix.auditoria@example.com'

async function request(urlPath, options = {}) {
  const url = new URL(`${BASE_URL}${urlPath}`)
  const headers = { 'x-test-bypass': 'ael-test-suite', ...(options.headers || {}) }
  if (options.body) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json'
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers }, (res) => {
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => {
        let body = data
        try {
          body = JSON.parse(data)
        } catch (_) {}
        resolve({ status: res.statusCode, body })
      })
    })
    req.on('error', reject)
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body))
    }
    req.end()
  })
}

async function getDb() {
  return mysql.createConnection({
    host: 'localhost',
    port: 3306,
    user: 'ael_dev',
    password: 'ael_dev_2024',
    database: 'cats',
  })
}

function auth(token) {
  return { Authorization: `Bearer ${token}` }
}

async function run() {
  console.log('======================================================================')
  console.log('MATRIZ DE TESTES DE AUTORIZAÇÃO — A&L TALENT')
  console.log('======================================================================\n')

  const results = []
  const db = await getDb()
  let recruiterUserId, adminUserId, superAdminUserId, candidateId, otherCandidateId, jobId, resumeAttachmentId

  function check(name, expected, got, detail = '') {
    const status = expected === got ? 'APROVADO' : 'FALHOU'
    results.push({ test: name, esperado: expected, obtido: got, status, detail })
  }

  try {
    // ─── SETUP: cria RH (recrutador), Administrador, candidato dono e candidato "outro" ───
    const pwdHash = await bcrypt.hash('senhaTeste123', 10)
    const [recruiterRes] = await db.query(
      `INSERT INTO user (user_name, first_name, last_name, password, access_level, can_change_password, is_test_user, is_active)
       VALUES (?, 'Matrix', 'Recrutador', ?, 200, 1, 1, 1)`,
      [`authz_recruiter_${Date.now()}`, pwdHash]
    )
    recruiterUserId = recruiterRes.insertId

    const [adminRes] = await db.query(
      `INSERT INTO user (user_name, first_name, last_name, password, access_level, can_change_password, is_test_user, is_active)
       VALUES (?, 'Matrix', 'Administrador', ?, 500, 1, 1, 1)`,
      [`authz_admin_${Date.now()}`, pwdHash]
    )
    adminUserId = adminRes.insertId

    superAdminUserId = 1 // conta Super Admin já existente e promovida nesta fase

    const [candRes] = await db.query(
      `INSERT INTO candidate (first_name, last_name, email1, is_active) VALUES ('Matrix','Dono',?,1)`,
      [EMAIL_TAG]
    )
    candidateId = candRes.insertId
    const scryptSalt = crypto.randomBytes(16).toString('hex')
    const scryptHash = crypto.scryptSync('senhaTeste123', scryptSalt, 64).toString('hex')
    await db.query(`INSERT INTO candidate_auth (candidate_id, password_hash) VALUES (?, ?)`, [
      candidateId,
      `${scryptSalt}:${scryptHash}`,
    ])

    const [otherCandRes] = await db.query(
      `INSERT INTO candidate (first_name, last_name, email1, is_active) VALUES ('Matrix','Outro','authzmatrix.outro.auditoria@example.com',1)`
    )
    otherCandidateId = otherCandRes.insertId

    const [attRes] = await db.query(
      `INSERT INTO attachment (data_item_type, data_item_id, title, original_filename, stored_filename, content_type, resume, file_size_kb, md5_sum, md5_sum_text, date_created, date_modified)
       VALUES (100, ?, 'Currículo Teste', 'teste.pdf', 'authz_matrix_test.pdf', 'application/pdf', 1, 5, '', '', NOW(), NOW())`,
      [candidateId]
    )
    resumeAttachmentId = attRes.insertId

    const recruiterLogin = await request('/api/admin/login', {
      method: 'POST',
      body: { username: (await db.query('SELECT user_name FROM user WHERE user_id=?', [recruiterUserId]))[0][0].user_name, password: 'senhaTeste123' },
    })
    const adminLogin = await request('/api/admin/login', {
      method: 'POST',
      body: { username: (await db.query('SELECT user_name FROM user WHERE user_id=?', [adminUserId]))[0][0].user_name, password: 'senhaTeste123' },
    })
    const superAdminLogin = await request('/api/admin/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin' },
    })
    const candidateLogin = await request('/api/talent-pool/login', {
      method: 'POST',
      body: { email: EMAIL_TAG, password: 'senhaTeste123' },
    })

    const recruiterToken = recruiterLogin.body?.token
    const adminToken = adminLogin.body?.token
    const superAdminToken = superAdminLogin.body?.token
    const candidateToken = candidateLogin.body?.token

    console.log('--- 1. VAGAS PÚBLICAS (todos devem ver) ---')
    const jobsVisitor = await request('/api/jobs')
    check('Vagas públicas · Visitante', 200, jobsVisitor.status)
    const jobsCandidate = await request('/api/jobs', { headers: auth(candidateToken) })
    check('Vagas públicas · Candidato', 200, jobsCandidate.status)

    console.log('--- 2. PERFIL DE CANDIDATO (RH vendo detalhe de um candidato) ---')
    const profileVisitor = await request(`/api/admin/candidates/${candidateId}`)
    check('Perfil de candidato (admin) · Visitante', 401, profileVisitor.status)
    const profileCandidate = await request(`/api/admin/candidates/${candidateId}`, { headers: auth(candidateToken) })
    check('Perfil de candidato (admin) · Candidato (não é RH)', 401, profileCandidate.status)
    const profileRecruiter = await request(`/api/admin/candidates/${candidateId}`, { headers: auth(recruiterToken) })
    check('Perfil de candidato (admin) · RH/Recrutador', 200, profileRecruiter.status)
    const profileSuperAdmin = await request(`/api/admin/candidates/${candidateId}`, { headers: auth(superAdminToken) })
    check('Perfil de candidato (admin) · Super Admin', 200, profileSuperAdmin.status)

    console.log('--- 3. CURRÍCULO (token de download temporário) ---')
    const dlVisitor = await request(`/api/attachments/${resumeAttachmentId}/download-token`, { method: 'POST' })
    check('Token de download de currículo · Visitante', 401, dlVisitor.status)
    const dlOwner = await request(`/api/attachments/${resumeAttachmentId}/download-token`, {
      method: 'POST',
      headers: auth(candidateToken),
    })
    check('Token de download de currículo · Candidato dono', 200, dlOwner.status)
    const dlRecruiter = await request(`/api/attachments/${resumeAttachmentId}/download-token`, {
      method: 'POST',
      headers: auth(recruiterToken),
    })
    check('Token de download de currículo · RH', 200, dlRecruiter.status)

    console.log('--- 4. GESTÃO DE VAGAS ---')
    const jobCreateVisitor = await request('/api/admin/jobs', { method: 'POST', body: { title: 'Vaga Teste Matrix' } })
    check('Criar vaga · Visitante', 401, jobCreateVisitor.status)
    const jobCreateCandidate = await request('/api/admin/jobs', {
      method: 'POST',
      headers: auth(candidateToken),
      body: { title: 'Vaga Teste Matrix' },
    })
    check('Criar vaga · Candidato', 401, jobCreateCandidate.status)
    const jobCreateRecruiter = await request('/api/admin/jobs', {
      method: 'POST',
      headers: auth(recruiterToken),
      body: { title: 'Vaga Teste Matrix (Authz)' },
    })
    check('Criar vaga · RH/Recrutador', 201, jobCreateRecruiter.status)
    jobId = jobCreateRecruiter.body?.joborder_id

    if (jobId) {
      const jobDeleteRecruiter = await request(`/api/admin/jobs/${jobId}`, { method: 'DELETE', headers: auth(recruiterToken) })
      check('Excluir vaga · RH/Recrutador (deve ser bloqueado)', 403, jobDeleteRecruiter.status)
      const jobDeleteAdmin = await request(`/api/admin/jobs/${jobId}`, { method: 'DELETE', headers: auth(adminToken) })
      check('Excluir vaga · Administrador', 200, jobDeleteAdmin.status)
    }

    console.log('--- 5. GESTÃO DE USUÁRIOS (exclusiva do Super Admin) ---')
    const usersVisitor = await request('/api/admin/users')
    check('Listar usuários · Visitante', 401, usersVisitor.status)
    const usersCandidate = await request('/api/admin/users', { headers: auth(candidateToken) })
    check('Listar usuários · Candidato', 401, usersCandidate.status)
    const usersRecruiter = await request('/api/admin/users', { headers: auth(recruiterToken) })
    check('Listar usuários · RH/Recrutador', 403, usersRecruiter.status)
    const usersAdmin = await request('/api/admin/users', { headers: auth(adminToken) })
    check('Listar usuários · Administrador comum', 403, usersAdmin.status)
    const usersSuperAdmin = await request('/api/admin/users', { headers: auth(superAdminToken) })
    check('Listar usuários · Super Administrador', 200, usersSuperAdmin.status)
  } finally {
    // Teardown
    try {
      await db.query(`DELETE FROM attachment WHERE stored_filename = 'authz_matrix_test.pdf'`)
      await db.query(`DELETE FROM candidate_auth WHERE candidate_id IN (?, ?)`, [candidateId || 0, otherCandidateId || 0])
      await db.query(`DELETE FROM candidate WHERE candidate_id IN (?, ?)`, [candidateId || 0, otherCandidateId || 0])
      await db.query(`DELETE FROM joborder WHERE title = 'Vaga Teste Matrix (Authz)'`)
      await db.query(`DELETE FROM user WHERE user_id IN (?, ?)`, [recruiterUserId || 0, adminUserId || 0])
    } catch (cleanErr) {
      console.warn('Aviso de limpeza de teste:', cleanErr.message)
    }
    await db.end()
  }

  console.log('\n======================================================================')
  console.log('RESUMO — MATRIZ DE AUTORIZAÇÃO:')
  console.log('======================================================================')
  console.table(results.map(({ test, esperado, obtido, status }) => ({ test, esperado, obtido, status })))

  const allPassed = results.every((r) => r.status === 'APROVADO')
  console.log(`\nStatus Geral: ${allPassed ? '✅ 100% APROVADO' : '❌ FALHAS ENCONTRADAS'}\n`)
  if (!allPassed) process.exit(1)
}

run().catch((err) => {
  console.error('Erro fatal na suíte de autorização:', err)
  process.exit(1)
})
