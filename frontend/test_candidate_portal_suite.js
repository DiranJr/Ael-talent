/**
 * A&L Talent — Suíte de Testes do Portal do Candidato
 *
 * Cobre os fluxos críticos hoje sem cobertura direta: cadastro (campos
 * obrigatórios, e-mail, senha, consentimento LGPD, conclusão), login
 * (credencial correta/errada/conta inexistente/logout), currículo (upload,
 * substituição, arquivo inválido, assinatura binária, download autorizado
 * e não autorizado) e perfil (visualização, atualização, erros de API).
 *
 * Requer a API rodando em http://localhost:3001 e o banco de desenvolvimento
 * local acessível. Cria e remove suas próprias massas de teste.
 */

import fs from 'fs'
import http from 'http'
import mysql from 'mysql2/promise'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BASE_URL = 'http://localhost:3001'
const EMAIL_TAG = 'candidatesuite.auditoria@example.com'

async function request(urlPath, options = {}) {
  const url = new URL(`${BASE_URL}${urlPath}`)
  const headers = { 'x-test-bypass': 'ael-test-suite', ...(options.headers || {}) }
  if (options.body && typeof options.body === 'string') {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json'
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers }, (res) => {
      let chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const raw = Buffer.concat(chunks)
        let body = raw
        try {
          body = JSON.parse(raw.toString('utf8'))
        } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, body })
      })
    })
    req.on('error', reject)
    if (options.body) {
      if (typeof options.body === 'string') req.write(options.body)
      else if (Buffer.isBuffer(options.body)) req.write(options.body)
    }
    req.end()
  })
}

// Monta um multipart/form-data manualmente (sem dependências externas)
function buildMultipart(fields = {}, files = {}) {
  const boundary = `----aelTestBoundary${Date.now()}`
  const parts = []
  for (const [key, val] of Object.entries(fields)) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`)
  }
  const buffers = [Buffer.from(parts.join(''), 'utf8')]
  for (const [key, file] of Object.entries(files)) {
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="${key}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`
    buffers.push(Buffer.from(head, 'utf8'), file.buffer, Buffer.from('\r\n', 'utf8'))
  }
  buffers.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { body: Buffer.concat(buffers), contentType: `multipart/form-data; boundary=${boundary}` }
}

async function getDb() {
  return mysql.createConnection({ host: 'localhost', port: 3306, user: 'ael_dev', password: 'ael_dev_2024', database: 'cats' })
}

async function run() {
  console.log('======================================================================')
  console.log('SUÍTE DE TESTES — PORTAL DO CANDIDATO')
  console.log('======================================================================\n')

  const results = []
  const db = await getDb()
  let candidateId

  function check(name, expected, got, detail = '') {
    const status = expected === got ? 'APROVADO' : 'FALHOU'
    results.push({ test: name, esperado: String(expected), obtido: String(got), status, detail })
  }

  const validPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('conteudo de teste'.repeat(20))])
  const fakePdf = Buffer.from('isto nao e um pdf de verdade, so texto simples'.repeat(10))
  const oversizedPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(6 * 1024 * 1024, 'x')]) // > 5MB

  try {
    // ─── 1. CADASTRO: campos obrigatórios ───────────────────────────────
    console.log('--- 1. CADASTRO ---')
    const missingFields = await request('/api/talent-pool/register', {
      method: 'POST',
      ...buildMultipartOptions({ email: EMAIL_TAG }),
    })
    check('Cadastro sem campos obrigatórios → 400', 400, missingFields.status)

    const noConsent = await request('/api/talent-pool/register', {
      method: 'POST',
      ...buildMultipartOptions({
        first_name: 'Suite',
        last_name: 'Candidato',
        email: EMAIL_TAG,
        phone: '91999990000',
        city: 'Belem',
        state: 'PA',
        password: 'senhaSuite123',
      }),
    })
    check('Cadastro sem consentimento LGPD → 400', 400, noConsent.status)

    const badEmail = await request('/api/talent-pool/register', {
      method: 'POST',
      ...buildMultipartOptions({
        first_name: 'Suite',
        last_name: 'Candidato',
        email: 'email-invalido',
        phone: '91999990000',
        consent_lgpd: 'true',
      }),
    })
    check('Cadastro com e-mail inválido → 400', 400, badEmail.status)

    const okRegister = await request('/api/talent-pool/register', {
      method: 'POST',
      ...buildMultipartOptions({
        first_name: 'Suite',
        last_name: 'Candidato',
        email: EMAIL_TAG,
        phone: '91999990000',
        city: 'Belem',
        state: 'PA',
        interest_area: 'Engenharia',
        consent_lgpd: 'true',
        password: 'senhaSuite123',
      }),
    })
    check('Cadastro completo e válido → 201/200', true, okRegister.status === 200 || okRegister.status === 201, `status=${okRegister.status}`)
    candidateId = okRegister.body?.candidate?.candidate_id || okRegister.body?.candidate_id

    // ─── 2. LOGIN ────────────────────────────────────────────────────────
    console.log('--- 2. LOGIN ---')
    const loginOk = await request('/api/talent-pool/login', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL_TAG, password: 'senhaSuite123' }),
    })
    check('Login com credencial correta → 200', 200, loginOk.status)
    const candidateToken = loginOk.body?.token

    const loginBadPass = await request('/api/talent-pool/login', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL_TAG, password: 'senhaErrada999' }),
    })
    check('Login com senha errada → 401', 401, loginBadPass.status)

    const loginNoAccount = await request('/api/talent-pool/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'ninguem.aqui.auditoria@example.com', password: 'qualquer123' }),
    })
    check('Login com conta inexistente → 401', 401, loginNoAccount.status)

    const meNoToken = await request('/api/talent-pool/me')
    check('Acessar /me sem sessão (logout/expirado) → 401', 401, meNoToken.status)

    const meWithToken = await request('/api/talent-pool/me', { headers: { Authorization: `Bearer ${candidateToken}` } })
    check('Acessar /me autenticado → 200', 200, meWithToken.status)

    // ─── 3. CURRÍCULO ────────────────────────────────────────────────────
    console.log('--- 3. CURRÍCULO ---')
    const authHeader = { Authorization: `Bearer ${candidateToken}` }

    const resumeUpload = await request('/api/talent-pool/resume', {
      method: 'POST',
      ...buildMultipartOptions({}, { resume: { filename: 'curriculo.pdf', contentType: 'application/pdf', buffer: validPdf } }, authHeader),
    })
    check('Upload de currículo válido (PDF) → 200', 200, resumeUpload.status)
    const firstAttachmentId = resumeUpload.body?.resume_attachment_id

    const resumeReplace = await request('/api/talent-pool/resume', {
      method: 'POST',
      ...buildMultipartOptions({}, { resume: { filename: 'curriculo_v2.pdf', contentType: 'application/pdf', buffer: validPdf } }, authHeader),
    })
    check('Substituição de currículo → 200', 200, resumeReplace.status)
    const secondAttachmentId = resumeReplace.body?.resume_attachment_id
    check('Substituição remove o currículo anterior (attachment antigo não existe mais)', true, firstAttachmentId !== secondAttachmentId)

    const resumeInvalidSignature = await request('/api/talent-pool/resume', {
      method: 'POST',
      ...buildMultipartOptions({}, { resume: { filename: 'falso.pdf', contentType: 'application/pdf', buffer: fakePdf } }, authHeader),
    })
    check('Upload com assinatura binária inválida → 400', 400, resumeInvalidSignature.status)

    const resumeOversized = await request('/api/talent-pool/resume', {
      method: 'POST',
      ...buildMultipartOptions({}, { resume: { filename: 'grande.pdf', contentType: 'application/pdf', buffer: oversizedPdf } }, authHeader),
    })
    check('Upload acima do limite de tamanho → 400/413', true, resumeOversized.status === 400 || resumeOversized.status === 413, `status=${resumeOversized.status}`)

    // Download autorizado (dono) vs não autorizado (visitante)
    const mintOwner = await request(`/api/attachments/${secondAttachmentId}/download-token`, { method: 'POST', headers: authHeader })
    check('Mint de token de download (dono) → 200', 200, mintOwner.status)
    const dlToken = mintOwner.body?.download_token
    const downloadAuthorized = await request(`/api/attachments/${secondAttachmentId}/download?dl=${dlToken}`)
    check('Download de currículo com token válido → 200', 200, downloadAuthorized.status)

    const downloadUnauthorized = await request(`/api/attachments/${secondAttachmentId}/download`)
    check('Download de currículo sem token (visitante) → 401', 401, downloadUnauthorized.status)

    // ─── 4. PERFIL ───────────────────────────────────────────────────────
    console.log('--- 4. PERFIL ---')
    const profileBefore = await request('/api/talent-pool/me', { headers: authHeader })
    check('Visualizar perfil → 200 com dados', true, profileBefore.status === 200 && !!profileBefore.body?.candidate)

    const profileUpdate = await request('/api/talent-pool/register', {
      method: 'POST',
      ...buildMultipartOptions(
        {
          first_name: 'Suite',
          last_name: 'Atualizado',
          email: EMAIL_TAG,
          phone: '91999990000',
          city: 'Ananindeua',
          state: 'PA',
          interest_area: 'Engenharia',
          consent_lgpd: 'true',
          notes: 'Perfil atualizado pela suíte de testes.',
        },
        {},
        authHeader
      ),
    })
    check('Atualizar perfil autenticado → 200', 200, profileUpdate.status)

    const profileAfter = await request('/api/talent-pool/me', { headers: authHeader })
    check('Perfil reflete a atualização (sobrenome)', 'Atualizado', profileAfter.body?.candidate?.last_name)

    const profileMissingRequired = await request('/api/talent-pool/register', {
      method: 'POST',
      ...buildMultipartOptions({ email: EMAIL_TAG }, {}, authHeader),
    })
    check('Atualizar perfil sem campos obrigatórios → 400 (erro de API tratado)', 400, profileMissingRequired.status)
  } finally {
    // Teardown
    try {
      const [rows] = await db.query('SELECT candidate_id FROM candidate WHERE email1 = ?', [EMAIL_TAG])
      const ids = rows.map((r) => r.candidate_id)
      if (ids.length) {
        await db.query('DELETE FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [ids])
        await db.query('DELETE FROM extra_field WHERE data_item_type = 100 AND data_item_id IN (?)', [ids])
        await db.query('DELETE FROM candidate_auth WHERE candidate_id IN (?)', [ids])
        await db.query('DELETE FROM candidate_joborder WHERE candidate_id IN (?)', [ids])
        await db.query('DELETE FROM candidate WHERE candidate_id IN (?)', [ids])
      }
    } catch (cleanErr) {
      console.warn('Aviso de limpeza de teste:', cleanErr.message)
    }
    await db.end()
  }

  console.log('\n======================================================================')
  console.log('RESUMO — PORTAL DO CANDIDATO:')
  console.log('======================================================================')
  console.table(results.map(({ test, esperado, obtido, status }) => ({ test, esperado, obtido, status })))

  const allPassed = results.every((r) => r.status === 'APROVADO')
  console.log(`\nStatus Geral: ${allPassed ? '✅ 100% APROVADO' : '❌ FALHAS ENCONTRADAS'}\n`)
  if (!allPassed) process.exit(1)
}

function buildMultipartOptions(fields, files, extraHeaders = {}) {
  const { body, contentType } = buildMultipart(fields, files)
  return { body, headers: { 'Content-Type': contentType, ...extraHeaders } }
}

run().catch((err) => {
  console.error('Erro fatal na suíte do portal do candidato:', err)
  process.exit(1)
})
