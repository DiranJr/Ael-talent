/**
 * A&L Talent — Suíte de regressão da auditoria pós-sprint
 *
 * Cada bloco reproduz um defeito confirmado na auditoria de regressão e falha no código
 * anterior à correção:
 *  1. O RH deixou de ver o histórico (activities) do candidato; o candidato via dados internos do RH.
 *  2. O candidato conseguia baixar anexos internos do RH vinculados ao próprio cadastro.
 *  3. A troca de currículo apagava anexos do OpenCATS e arquivos de outros com o mesmo nome.
 *  4. Erro de leitura do arquivo no download derrubava a API.
 *  5. HTML/SVG anexado era exibido inline pelo navegador (agora sempre baixado).
 *  6. Vaga Active-Share oculta pelo administrador continuava publicada.
 *  7. Cadastro com vaga encerrada dizia apenas "cadastro realizado", sem avisar.
 *  8. Filtro por área ignorava valores antigos separados por vírgula.
 *  9. Candidato com dois currículos aparecia duplicado na lista de candidaturas do RH.
 * 10. Editar um usuário sem mudar o nível encerrava a sessão dele.
 * 11. DOCX enviado como application/octet-stream (Android) era recusado; nome com acento corrompido.
 *
 * Usa somente dados fictícios (@teste.invalid) e remove o que criou.
 * Requer a API em NODE_ENV=test, sem ATTACHMENTS_PATH, e UPLOAD_PATH igual ao da API.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import mysql from 'mysql2/promise'
import { API_URL, TEST_DB } from './test_env.js'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const RUN_ID = Date.now()
const UPLOAD_DIR = process.env.UPLOAD_PATH ? path.resolve(process.env.UPLOAD_PATH) : null
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const SUPER = { username: 'superadmin.homolog', password: 'HomologSA2026!' }

const pad = (head, size = 2048) => Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, size - head.length), 0x20)])
const FILES = {
  pdf: (name = 'curriculo.pdf') => ({ data: pad('%PDF-1.4\n% curriculo ficticio\n'), type: 'application/pdf', name }),
  jpg: () => ({ data: pad([0xff, 0xd8, 0xff, 0xe0]), type: 'image/jpeg', name: 'foto.jpg' }),
  docxOctet: () => ({
    data: pad(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml word/document.xml')])),
    type: 'application/octet-stream',
    name: 'curriculo-android.docx',
  }),
}

function form(fields, files = []) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(fields)) fd.append(key, String(value))
  for (const [field, file] of files) fd.append(field, new Blob([file.data], { type: file.type }), file.name)
  return fd
}

async function call(urlPath, { method = 'GET', token, body, json } = {}) {
  const headers = { ...BYPASS }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json !== undefined) headers['Content-Type'] = 'application/json'
  try {
    const res = await fetch(`${API_URL}${urlPath}`, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : body,
    })
    const text = await res.text()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch (_) {}
    return { status: res.status, body: parsed, headers: res.headers }
  } catch (err) {
    return { status: 0, error: err.cause?.code || err.message }
  }
}
const msg = (r) => r.body?.error || r.body?.message || ''
const portalName = (kind, ext) => `${kind}_${RUN_ID % 100000}_${crypto.randomBytes(8).toString('hex')}.${ext}`

async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DE REGRESSÃO DA AUDITORIA — A&L TALENT (${API_URL})`)
  console.log('======================================================================\n')

  if (!UPLOAD_DIR || !fs.existsSync(UPLOAD_DIR)) {
    console.error('❌ UPLOAD_PATH não definido ou inexistente: a suíte precisa criar e conferir arquivos em disco.')
    process.exit(1)
  }

  const results = []
  const check = (name, expected, got) => {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  const db = await mysql.createConnection(TEST_DB)
  const created = { candidates: [], jobs: [], users: [], files: [], dirs: [], otherAttachments: [] }
  let seq = 0
  const newEmail = () => `aud_${RUN_ID}_${++seq}@teste.invalid`
  const baseFields = (email, extra = {}) => ({
    first_name: 'Auditoria',
    last_name: 'Regressao',
    email,
    phone: '11999990000',
    city: 'Parauapebas',
    state: 'PA',
    consent_lgpd: 'true',
    ...extra,
  })
  const findCandidate = async (email) =>
    (await db.query('SELECT candidate_id FROM candidate WHERE email1 = ?', [email]))[0][0]?.candidate_id || null
  const register = async (extra = {}, files = []) => {
    const email = newEmail()
    const res = await call('/api/talent-pool/register', { method: 'POST', body: form(baseFields(email, extra), files) })
    await sleep(200)
    const id = await findCandidate(email)
    if (id) created.candidates.push(id)
    return { res, email, id, token: res.body?.token }
  }
  const createJob = async (fields) => {
    const [r] = await db.query('INSERT INTO joborder SET ?, date_created = NOW(), date_modified = NOW()', [
      { title: `AUD ${RUN_ID} vaga`, description: 'Vaga fictícia', status: 'Active-Share', public: 1, company_id: 2, ...fields },
    ])
    created.jobs.push(r.insertId)
    return r.insertId
  }
  const insertAttachment = async (candidateId, fields) => {
    const [r] = await db.query(
      `INSERT INTO attachment SET ?, data_item_type = 100, data_item_id = ?, md5_sum = '', md5_sum_text = '',
       file_size_kb = 2, date_created = NOW(), date_modified = NOW()`,
      [fields, candidateId]
    )
    return r.insertId
  }
  const writeUpload = (name, data = pad('%PDF-1.4\n')) => {
    fs.writeFileSync(path.join(UPLOAD_DIR, name), data)
    created.files.push(name)
  }
  const adminLogin = async (creds) => (await call('/api/admin/login', { method: 'POST', json: creds })).body?.token
  const download = async (attachmentId, token) => {
    const minted = await call(`/api/attachments/${attachmentId}/download-token`, { method: 'POST', token })
    if (minted.status !== 200) return { status: minted.status, minted }
    return call(`/api/attachments/${attachmentId}/download?dl=${encodeURIComponent(minted.body.download_token)}`)
  }

  try {
    const adminToken = await adminLogin(SUPER)
    check('Login do Super Admin fictício', true, Boolean(adminToken))

    // ── Candidato base: cadastro com vaga aberta, foto e currículo ──
    const openJob = await createJob({})
    const base = await register({ job_id: openJob }, [
      ['photo', FILES.jpg()],
      ['resume', FILES.pdf()],
    ])
    check('Cadastro base com vaga aberta · 200', 200, base.res.status)
    const candId = base.id

    console.log('--- 1. HISTÓRICO DO RH × DADOS DO CANDIDATO ---')
    await db.query(
      `INSERT INTO extra_field (data_item_id, data_item_type, field_name, value) VALUES (?, 100, 'Parecer Interno RH', 'nota interna fictícia')`,
      [candId]
    )
    const staffView = await call(`/api/talent-pool/candidates/${candId}`, { token: adminToken })
    check('RH vê o histórico (activities) do candidato', true, (staffView.body?.candidate?.activities || []).length > 0)
    const me = await call('/api/talent-pool/me', { token: base.token })
    const meCand = me.body?.candidate || {}
    check('Candidato não recebe o histórico interno', 0, (meCand.activities || []).length)
    check('Candidato não recebe campo extra interno do RH', false, 'Parecer Interno RH' in (meCand.extra_fields || {}))
    check(
      'Candidato não recebe stored_filename dos anexos',
      false,
      (meCand.attachments || []).some((a) => 'stored_filename' in a)
    )

    console.log('--- 2. ANEXO INTERNO DO RH ---')
    const rhFile = portalName('resume', 'pdf')
    writeUpload(rhFile)
    const rhAtt = await insertAttachment(candId, {
      title: 'Parecer técnico RH',
      original_filename: 'parecer.pdf',
      stored_filename: rhFile,
      content_type: 'application/pdf',
      resume: 0,
      directory_name: '',
    })
    const meAfterRh = await call('/api/talent-pool/me', { token: base.token })
    check(
      'Anexo interno do RH não aparece para o candidato',
      false,
      (meAfterRh.body?.candidate?.attachments || []).some((a) => Number(a.attachment_id) === rhAtt)
    )
    check(
      'Candidato não consegue token de download do anexo interno (403)',
      403,
      (await call(`/api/attachments/${rhAtt}/download-token`, { method: 'POST', token: base.token })).status
    )
    check('RH baixa o anexo interno (200)', 200, (await download(rhAtt, adminToken)).status)
    const ownResume = meAfterRh.body?.candidate?.resume_attachment_id
    check('Candidato continua baixando o próprio currículo (200)', 200, (await download(ownResume, base.token)).status)

    console.log('--- 3. TROCA DE CURRÍCULO PRESERVA ANEXOS DE OUTROS ---')
    const [[oldResumeRow]] = await db.query(
      `SELECT stored_filename FROM attachment WHERE data_item_type = 100 AND data_item_id = ? AND resume = 1`,
      [candId]
    )
    // Anexo do OpenCATS com o mesmo nome de um arquivo de outro candidato na raiz do diretório de upload
    const sharedName = portalName('resume', 'pdf')
    writeUpload(sharedName)
    const opencatsAtt = await insertAttachment(candId, {
      title: 'Currículo importado pelo OpenCATS',
      original_filename: 'importado.pdf',
      stored_filename: sharedName,
      content_type: 'application/pdf',
      resume: 1,
      directory_name: `opencats_${RUN_ID}`,
    })
    const replaced = await call('/api/talent-pool/resume', {
      method: 'POST',
      token: base.token,
      body: form({}, [['resume', FILES.pdf('novo.pdf')]]),
    })
    await sleep(300)
    check('Troca de currículo · 200', 200, replaced.status)
    const [[opencatsStill]] = await db.query('SELECT COUNT(*) AS n FROM attachment WHERE attachment_id = ?', [opencatsAtt])
    check('Anexo do OpenCATS continua no banco', 1, Number(opencatsStill.n))
    check('Arquivo de mesmo nome de outro registro continua em disco', true, fs.existsSync(path.join(UPLOAD_DIR, sharedName)))
    const [[rhStill]] = await db.query('SELECT COUNT(*) AS n FROM attachment WHERE attachment_id = ?', [rhAtt])
    check('Anexo interno do RH continua no banco', 1, Number(rhStill.n))
    check('Arquivo do currículo antigo do portal foi removido', false, fs.existsSync(path.join(UPLOAD_DIR, oldResumeRow.stored_filename)))
    // O OpenCATS marca "Resume = Yes" por padrão: documento do RH anexado por lá chega com resume = 1
    // Anexo próprio para este bloco: não depende de o bloco anterior ter preservado o anexo do OpenCATS
    const opencatsRhDoc = await insertAttachment(candId, {
      title: 'Parecer de entrevista',
      original_filename: 'Parecer_entrevista_RH.pdf',
      stored_filename: portalName('resume', 'pdf'),
      content_type: 'application/pdf',
      resume: 1,
      directory_name: `opencats_rh_${RUN_ID}`,
    })
    const meAfterOpencats = await call('/api/talent-pool/me', { token: base.token })
    check(
      'Anexo do OpenCATS com resume = 1 não aparece para o candidato',
      false,
      (meAfterOpencats.body?.candidate?.attachments || []).some((a) => Number(a.attachment_id) === opencatsRhDoc)
    )
    check(
      'Anexo do OpenCATS com resume = 1 não vira o currículo do candidato',
      true,
      meAfterOpencats.body?.candidate?.resume_attachment_id !== opencatsRhDoc
    )
    check(
      'Candidato não consegue token de download do anexo do OpenCATS (403)',
      403,
      (await call(`/api/attachments/${opencatsRhDoc}/download-token`, { method: 'POST', token: base.token })).status
    )
    check(
      'Candidato não recebe o nome do arquivo em disco da foto (campo extra)',
      false,
      'Foto de Perfil' in (meAfterOpencats.body?.candidate?.extra_fields || {})
    )
    const opencatsDl = await download(opencatsAtt, adminToken)
    check('Anexo do OpenCATS sem ATTACHMENTS_PATH · 404 explicativo', [404, true], [opencatsDl.status, msg(opencatsDl).includes('OpenCATS')])

    console.log('--- 4. ERRO DE LEITURA NO DOWNLOAD NÃO DERRUBA A API ---')
    const dirName = portalName('resume', 'pdf')
    fs.mkdirSync(path.join(UPLOAD_DIR, dirName))
    created.dirs.push(dirName)
    const brokenAtt = await insertAttachment(candId, {
      title: 'Parecer quebrado RH',
      original_filename: 'quebrado.pdf',
      stored_filename: dirName,
      content_type: 'application/pdf',
      resume: 0,
      directory_name: '',
    })
    const broken = await download(brokenAtt, adminToken)
    check('Download com erro de leitura · resposta de erro (não 200)', true, broken.status >= 400)
    await sleep(300)
    check('API continua no ar após erro de leitura', 200, (await call('/api/health')).status)

    console.log('--- 5. TIPOS NÃO SEGUROS SÃO BAIXADOS, NÃO EXIBIDOS ---')
    const htmlFile = portalName('resume', 'pdf')
    writeUpload(htmlFile, Buffer.from('<html><script>alert(1)</script></html>'))
    const htmlAtt = await insertAttachment(candId, {
      title: 'Documento HTML RH',
      original_filename: 'pagina.html',
      stored_filename: htmlFile,
      content_type: 'text/html',
      resume: 0,
      directory_name: '',
    })
    const htmlDl = await download(htmlAtt, adminToken)
    check('HTML anexado · Content-Disposition: attachment', true, /^attachment/i.test(htmlDl.headers?.get('content-disposition') || ''))
    const pdfDl = await download(rhAtt, adminToken)
    check('PDF anexado · Content-Disposition: inline', true, /^inline/i.test(pdfDl.headers?.get('content-disposition') || ''))

    console.log('--- 6. VAGA OCULTA PELO ADMINISTRADOR ---')
    const hiddenJob = await createJob({ is_admin_hidden: 1 })
    const jobs = await call('/api/jobs')
    check('Vaga Active-Share oculta não aparece na lista pública', false, (jobs.body?.jobs || []).some((j) => Number(j.joborder_id) === hiddenJob))
    check('Vaga Active-Share oculta · detalhe 404', 404, (await call(`/api/jobs/${hiddenJob}`)).status)

    const publishHidden = await call(`/api/admin/jobs/${hiddenJob}/status`, {
      method: 'PATCH',
      token: adminToken,
      json: { action: 'publish' },
    })
    check(
      'Publicar vaga oculta no OpenCATS · recusado com aviso (409)',
      [409, true],
      [publishHidden.status, msg(publishHidden).includes('oculta pelo administrador')]
    )

    console.log('--- 6b. ANEXOS QUE NÃO SÃO DE CANDIDATO ---')
    const [companyAttIns] = await db.query(
      `INSERT INTO attachment SET data_item_type = 200, data_item_id = 2, title = 'Contrato fictício', original_filename = 'contrato.pdf',
       stored_filename = ?, content_type = 'application/pdf', resume = 0, directory_name = '', md5_sum = '', md5_sum_text = '',
       file_size_kb = 2, date_created = NOW(), date_modified = NOW()`,
      [rhFile]
    )
    created.otherAttachments.push(companyAttIns.insertId)
    check(
      'RH não obtém link de anexo de empresa pelo portal (404)',
      404,
      (await call(`/api/attachments/${companyAttIns.insertId}/download-token`, { method: 'POST', token: adminToken })).status
    )

    console.log('--- 7. CADASTRO COM VAGA ENCERRADA ---')
    const closedJob = await createJob({ status: 'Closed', public: 0 })
    const closed = await register({ job_id: closedJob })
    check('Cadastro com vaga encerrada · 200 (perfil salvo)', 200, closed.res.status)
    check('Resposta indica job_unavailable', true, closed.res.body?.job_unavailable === true)
    check('Mensagem avisa que a vaga não aceita candidaturas', true, msg(closed.res).includes('não está mais aceitando'))
    const [[closedLink]] = await db.query('SELECT COUNT(*) AS n FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?', [
      closed.id,
      closedJob,
    ])
    check('Nenhuma candidatura criada na vaga encerrada', 0, Number(closedLink.n))
    check('Cadastro com vaga aberta · job_unavailable false', false, base.res.body?.job_unavailable)

    console.log('--- 7b. CADASTROS SIMULTÂNEOS COM FOTO E CURRÍCULO ---')
    // Antes: a busca do anexo anterior (FOR UPDATE) de candidatos novos travava intervalos do índice
    // e cadastros simultâneos entravam em deadlock (500 para um deles)
    const burst = await Promise.all(
      Array.from({ length: 8 }, () =>
        register({}, [
          ['photo', FILES.jpg()],
          ['resume', FILES.pdf()],
        ])
      )
    )
    check('8 cadastros simultâneos com arquivos · todos 200', [200], [...new Set(burst.map((b) => b.res.status))])

    console.log('--- 8. FILTRO POR ÁREA COM VALOR ANTIGO SEPARADO POR VÍRGULA ---')
    // Área da lista oficial: para ela o filtro compara item a item (sem LIKE)
    const filters = await call('/api/filters')
    const areaList = (filters.body?.interest_areas || []).map((a) => a?.value ?? a)
    const areaTag = areaList[1] || areaList[0]
    check('Pré-condição: lista de áreas de interesse disponível', true, Boolean(areaTag))
    await db.query(
      `DELETE FROM extra_field WHERE data_item_type = 100 AND data_item_id = ? AND field_name = 'Area de Interesse'`,
      [candId]
    )
    await db.query(
      `INSERT INTO extra_field (data_item_id, data_item_type, field_name, value) VALUES (?, 100, 'Area de Interesse', ?)`,
      [candId, `Área antiga do OpenCATS,${areaTag}`]
    )
    const byArea = await call(`/api/talent-pool/candidates?area=${encodeURIComponent(areaTag)}`, { token: adminToken })
    check('Filtro por área encontra valor separado por vírgula', true, (byArea.body?.candidates || []).some((c) => Number(c.candidate_id) === candId))

    console.log('--- 9. CANDIDATURAS SEM LINHAS DUPLICADAS ---')
    // Segundo currículo (ex.: importado pelo OpenCATS), independente do bloco 3
    await insertAttachment(candId, {
      title: 'Currículo antigo OpenCATS',
      original_filename: 'antigo.pdf',
      stored_filename: portalName('resume', 'pdf'),
      content_type: 'application/pdf',
      resume: 1,
      directory_name: `opencats_b_${RUN_ID}`,
    })
    const [[resumeCount]] = await db.query(
      'SELECT COUNT(*) AS n FROM attachment WHERE data_item_type = 100 AND data_item_id = ? AND resume = 1',
      [candId]
    )
    check('Pré-condição: candidato com 2 ou mais currículos', true, Number(resumeCount.n) >= 2)
    const apps = await call(`/api/admin/candidates?joborder_id=${openJob}`, { token: adminToken })
    check('Candidato aparece uma única vez na lista de candidaturas', 1, (apps.body?.candidates || []).filter((c) => Number(c.candidate_id) === candId).length)

    console.log('--- 10. EDIÇÃO DE USUÁRIO SEM MUDAR O NÍVEL MANTÉM A SESSÃO ---')
    const userName = `aud.${RUN_ID}`
    const userPass = 'AuditoriaRH2026!'
    const createdUser = await call('/api/admin/users', {
      method: 'POST',
      token: adminToken,
      json: { user_name: userName, first_name: 'Auditoria', last_name: 'Recrutador', email: `${userName}@teste.invalid`, password: userPass, access_level: 200 },
    })
    check('Criação do recrutador fictício', true, createdUser.status === 200 || createdUser.status === 201)
    const [[userRow]] = await db.query('SELECT user_id FROM user WHERE user_name = ?', [userName])
    if (userRow) created.users.push(userRow.user_id)
    const userToken = await adminLogin({ username: userName, password: userPass })
    const sameLevel = await call(`/api/admin/users/${userRow?.user_id}`, {
      method: 'PUT',
      token: adminToken,
      json: { first_name: 'Auditoria Editado', last_name: 'Recrutador', access_level: 200 },
    })
    check('Edição sem mudar o nível · 200', 200, sameLevel.status)
    check('Sessão do usuário continua válida após editar só o nome', 200, (await call('/api/admin/stats', { token: userToken })).status)
    await call(`/api/admin/users/${userRow?.user_id}`, {
      method: 'PUT',
      token: adminToken,
      json: { first_name: 'Auditoria Editado', last_name: 'Recrutador', access_level: 500 },
    })
    check('Mudança real de nível encerra a sessão (401)', 401, (await call('/api/admin/stats', { token: userToken })).status)

    console.log('--- 11. DOCX COMO OCTET-STREAM E NOME COM ACENTO ---')
    const android = await call('/api/talent-pool/resume', {
      method: 'POST',
      token: base.token,
      body: form({}, [['resume', FILES.docxOctet()]]),
    })
    check('DOCX enviado como application/octet-stream · 200', 200, android.status)
    const [[docxRow]] = await db.query(
      `SELECT content_type FROM attachment WHERE data_item_type = 100 AND data_item_id = ? AND resume = 1 AND COALESCE(directory_name, '') = ''`,
      [candId]
    )
    check(
      'DOCX gravado com o tipo correto',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      docxRow?.content_type
    )
    const accentName = 'Currículo João Conceição.pdf'
    const accented = await call('/api/talent-pool/resume', {
      method: 'POST',
      token: base.token,
      body: form({}, [['resume', FILES.pdf(accentName)]]),
    })
    check('Currículo com acento no nome · 200', 200, accented.status)
    check('Nome com acento preservado (UTF-8)', accentName, accented.body?.resume_filename)
  } finally {
    const ids = (list) => (list.length ? list : [0])
    try {
      const [rows] = await db.query('SELECT stored_filename, directory_name FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [
        ids(created.candidates),
      ])
      for (const { stored_filename, directory_name } of rows) {
        if (stored_filename && !directory_name) fs.rmSync(path.join(UPLOAD_DIR, path.basename(stored_filename)), { force: true, recursive: true })
      }
      for (const name of created.files) fs.rmSync(path.join(UPLOAD_DIR, name), { force: true })
      for (const name of created.dirs) fs.rmSync(path.join(UPLOAD_DIR, name), { force: true, recursive: true })
      await db.query('DELETE FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [ids(created.candidates)])
      for (const table of ['activity', 'candidate_joborder_status_history', 'candidate_joborder']) {
        const column = table === 'activity' ? 'data_item_id' : 'candidate_id'
        await db.query(`DELETE FROM ${table} WHERE ${column} IN (?)`, [ids(created.candidates)])
      }
      await db.query('DELETE FROM extra_field WHERE data_item_type = 100 AND data_item_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM candidate_auth WHERE candidate_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM candidate WHERE candidate_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM joborder WHERE joborder_id IN (?)', [ids(created.jobs)])
      await db.query('DELETE FROM user WHERE user_id IN (?)', [ids(created.users)])
      await db.query('DELETE FROM attachment WHERE attachment_id IN (?)', [ids(created.otherAttachments)])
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
  console.error('❌ Erro fatal na suíte de regressão da auditoria:', err)
  process.exit(1)
})
