/**
 * A&L Talent — Suíte de Edição de Vagas
 *
 * Valida que editar uma vaga altera a própria vaga (mesmo ID, sem duplicar), preserva
 * publicação, candidaturas e histórico, e respeita o escopo do recrutador no backend.
 *
 * Requer a API rodando com NODE_ENV=test (porta via API_PORT ou PORT, padrão 3001) e o
 * banco de desenvolvimento local acessível. Cria e remove suas próprias massas de teste.
 */

import http from 'node:http'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import { API_URL, TEST_DB } from './test_env.js'

const BASE_URL = API_URL
const RUN_ID = Date.now()
const TAG = `EDITJOB ${RUN_ID}`
const SECRET_NOTE = `nota interna sigilosa ${RUN_ID}`

async function request(urlPath, options = {}) {
  const url = new URL(`${BASE_URL}${urlPath}`)
  const headers = { 'x-test-bypass': 'ael-test-suite', ...(options.headers || {}) }
  if (options.body) headers['Content-Type'] = 'application/json'
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers }, (res) => {
      let data = ''
      res.on('data', (chunk) => {
        data += chunk
      })
      res.on('end', () => {
        let body = data
        try {
          body = JSON.parse(data)
        } catch (_) {}
        resolve({ status: res.statusCode, body })
      })
    })
    req.on('error', reject)
    if (options.body) req.write(JSON.stringify(options.body))
    req.end()
  })
}

async function getDb() {
  return mysql.createConnection(TEST_DB)
}

function auth(token) {
  return { Authorization: `Bearer ${token}` }
}

async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DE EDIÇÃO DE VAGAS — A&L TALENT (${BASE_URL})`)
  console.log('======================================================================\n')

  const results = []
  const db = await getDb()
  const userIds = []
  const jobIds = []
  const departmentIds = []
  let candidateId

  function check(name, expected, got) {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  async function createUser(label, accessLevel, isActive = 1) {
    const userName = `editjob_${label}_${RUN_ID}`
    const [res] = await db.query(
      `INSERT INTO user (user_name, first_name, last_name, password, access_level, can_change_password, is_test_user, is_active)
       VALUES (?, 'EditJob', ?, ?, ?, 1, 1, ?)`,
      [userName, label, await bcrypt.hash('senhaTeste123', 10), accessLevel, isActive]
    )
    userIds.push(res.insertId)
    if (!isActive) return { id: res.insertId }
    const login = await request('/api/admin/login', {
      method: 'POST',
      body: { username: userName, password: 'senhaTeste123' },
    })
    if (!login.body?.token) throw new Error(`Login de ${label} falhou (HTTP ${login.status}).`)
    return { id: res.insertId, token: login.body.token }
  }

  async function createDepartment(label) {
    const [res] = await db.query(
      'INSERT INTO company_department (name, company_id, date_created, created_by) VALUES (?, 2, NOW(), 1)',
      [`${TAG} ${label}`]
    )
    departmentIds.push(res.insertId)
    return res.insertId
  }

  async function createJob(suffix, fields = {}) {
    const job = {
      title: `${TAG} ${suffix}`,
      description: 'Descrição original',
      notes: SECRET_NOTE,
      type: 'Full Time',
      status: 'Active-Share',
      public: 1,
      city: 'Parauapebas',
      state: 'PA',
      company_id: 2,
      recruiter: null,
      openings: 3,
      openings_available: 2,
      ...fields,
    }
    const [res] = await db.query('INSERT INTO joborder SET ?, date_created = NOW(), date_modified = NOW()', [job])
    jobIds.push(res.insertId)
    return res.insertId
  }

  const readJob = async (id) => (await db.query('SELECT * FROM joborder WHERE joborder_id = ?', [id]))[0][0]
  const countJobs = async () =>
    (await db.query('SELECT COUNT(*) AS total FROM joborder WHERE title LIKE ?', [`${TAG}%`]))[0][0].total
  const readLinks = async (id) =>
    Promise.all(
      [
        'SELECT * FROM candidate_joborder WHERE joborder_id = ?',
        'SELECT * FROM candidate_joborder_status_history WHERE joborder_id = ?',
        'SELECT * FROM activity WHERE joborder_id = ?',
      ].map(async (sql) => (await db.query(sql, [id]))[0])
    )
  const put = (id, token, body) =>
    request(`/api/admin/jobs/${id}`, { method: 'PUT', headers: token ? auth(token) : {}, body })
  const patch = (id, token, action) =>
    request(`/api/admin/jobs/${id}/status`, { method: 'PATCH', headers: token ? auth(token) : {}, body: { action } })
  const get = (id, token) => request(`/api/admin/jobs/${id}`, { headers: token ? auth(token) : {} })

  try {
    // ─── SETUP ───
    const admin = await createUser('Admin', 500)
    const recruiter = await createUser('Recrutador', 200)
    const otherRecruiter = await createUser('Outro', 200)
    const inactiveUser = await createUser('Inativo', 200, 0)
    const deptA = await createDepartment('Área A')
    const deptB = await createDepartment('Área B')

    const jobId = await createJob('publicada', { company_department_id: deptA, recruiter: recruiter.id })
    const [cand] = await db.query(
      `INSERT INTO candidate (first_name, last_name, email1, is_active) VALUES ('EditJob','Candidato',?,1)`,
      [`editjob.${RUN_ID}@example.com`]
    )
    candidateId = cand.insertId
    await db.query(
      `INSERT INTO candidate_joborder (candidate_id, joborder_id, status, date_submitted, date_created, date_modified, added_by)
       VALUES (?, ?, 300, NOW(), NOW(), NOW(), 1)`,
      [candidateId, jobId]
    )
    await db.query(
      `INSERT INTO candidate_joborder_status_history (candidate_id, joborder_id, date, status_from, status_to)
       VALUES (?, ?, NOW(), 0, 100), (?, ?, NOW(), 100, 300)`,
      [candidateId, jobId, candidateId, jobId]
    )
    await db.query(
      `INSERT INTO activity (data_item_type, data_item_id, joborder_id, entered_by, date_occurred, date_created, date_modified, type, notes)
       VALUES (100, ?, ?, 1, NOW(), NOW(), NOW(), 400, 'Triagem de teste')`,
      [candidateId, jobId]
    )

    console.log('--- 1. DETALHE PARA O FORMULÁRIO ---')
    const detail = await get(jobId, admin.token)
    check('GET · Administrador', 200, detail.status)
    const { joborder_id, company_department_id, recruiter_id, recruiter_name, department_name, notes, status } =
      detail.body?.job || {}
    check(
      'GET devolve todos os campos do formulário',
      [jobId, deptA, recruiter.id, 'EditJob Recrutador', `${TAG} Área A`, SECRET_NOTE, 'Active-Share', 1, 3],
      [
        joborder_id,
        company_department_id,
        recruiter_id,
        recruiter_name,
        department_name,
        notes,
        status,
        detail.body?.job?.public,
        detail.body?.job?.openings,
      ]
    )

    console.log('--- 2. EDIÇÃO COMPLETA DE VAGA PUBLICADA ---')
    const linksBefore = await readLinks(jobId)
    const totalBefore = await countJobs()
    const edited = {
      title: `${TAG} editada`,
      description: 'Descrição nova\n- Requisito "A" & <B>',
      notes: `${SECRET_NOTE} (editada)`,
      type: 'Temporário',
      city: 'Canaã dos Carajás',
      state: 'MA',
      department_id: String(deptB),
      recruiter_id: String(otherRecruiter.id),
      openings: 5,
    }
    const fullPut = await put(jobId, admin.token, edited)
    check('PUT de todos os campos · Administrador', 200, fullPut.status)
    const after = await readJob(jobId)
    check(
      'Todos os campos gravados na mesma vaga',
      [edited.title, edited.description, edited.notes, edited.type, edited.city, edited.state, deptB, otherRecruiter.id, 5],
      [
        after.title,
        after.description,
        after.notes,
        after.type,
        after.city,
        after.state,
        after.company_department_id,
        after.recruiter,
        after.openings,
      ]
    )
    check('Resposta mantém o mesmo ID', jobId, fullPut.body?.joborder_id)
    check('Nenhuma vaga duplicada', totalBefore, await countJobs())
    check('Continua publicada', ['Active-Share', 1], [after.status, after.public])
    check('Posições disponíveis acompanham o total (2 + 2)', 4, after.openings_available)
    check('Candidatura, histórico e atividade intactos', linksBefore, await readLinks(jobId))

    console.log('--- 3. PORTAL PÚBLICO ---')
    const publicJob = await request(`/api/jobs/${jobId}`)
    check(
      'API pública reflete a edição',
      [200, edited.title, edited.description, edited.city, edited.type, `${TAG} Área B`],
      [
        publicJob.status,
        publicJob.body?.job?.title,
        publicJob.body?.job?.description,
        publicJob.body?.job?.city,
        publicJob.body?.job?.type,
        publicJob.body?.job?.department,
      ]
    )
    check('Notas internas fora do detalhe público', false, JSON.stringify(publicJob.body).includes(SECRET_NOTE))
    const publicList = await request(`/api/jobs?q=${encodeURIComponent(TAG)}`)
    check('Vaga editada na lista pública', true, publicList.body?.jobs?.some((j) => j.joborder_id === jobId))
    check('Notas internas fora da lista pública', false, JSON.stringify(publicList.body).includes(SECRET_NOTE))

    console.log('--- 4. CAMPOS AUSENTES E PUBLICAÇÃO ---')
    await put(jobId, admin.token, { title: `${TAG} só título`, recruiter_id: null })
    const partial = await readJob(jobId)
    const { title: _t1, date_modified: _d1, ...restAfter } = after
    const { title: partialTitle, date_modified: _d2, ...restPartial } = partial
    check('Título alterado isoladamente', `${TAG} só título`, partialTitle)
    check('Campos ausentes preservados (e recrutador vazio mantém o atual)', restAfter, restPartial)

    const closedId = await createJob('encerrada', { status: 'Closed', public: 0, type: 'CLT (Presencial)' })
    const closedPut = await put(closedId, admin.token, { title: `${TAG} encerrada editada`, city: 'Marabá' })
    const closed = await readJob(closedId)
    check(
      'Vaga encerrada continua encerrada',
      [200, 'Closed', 0, 'Marabá', 'CLT (Presencial)'],
      [closedPut.status, closed.status, closed.public, closed.city, closed.type]
    )
    const pausedId = await createJob('pausada', { status: 'On Hold', public: 0 })
    check('GET de vaga pausada', 200, (await get(pausedId, admin.token)).status)
    await put(pausedId, admin.token, { title: `${TAG} pausada editada` })
    let paused = await readJob(pausedId)
    check('Vaga pausada continua pausada', ['On Hold', 0], [paused.status, paused.public])
    await put(pausedId, admin.token, { title: paused.title, is_public: true })
    paused = await readJob(pausedId)
    check('is_public: true publica', ['Active-Share', 1], [paused.status, paused.public])
    await put(pausedId, admin.token, { title: paused.title, is_public: false })
    paused = await readJob(pausedId)
    check('is_public: false pausa', ['On Hold', 0], [paused.status, paused.public])
    check('Vaga despublicada some do portal', 404, (await request(`/api/jobs/${pausedId}`)).status)

    console.log('--- 5. ESCOPO DO RECRUTADOR ---')
    // jobId agora pertence a otherRecruiter
    const snapshot = await readJob(jobId)
    check('GET · Recrutador fora do escopo', 403, (await get(jobId, recruiter.token)).status)
    check('PUT · Recrutador fora do escopo', 403, (await put(jobId, recruiter.token, { title: `${TAG} invasão` })).status)
    check('PATCH · Recrutador fora do escopo', 403, (await patch(jobId, recruiter.token, 'close')).status)
    check('Vaga de terceiro não foi alterada', snapshot, await readJob(jobId))
    check('GET · Recrutador responsável', 200, (await get(jobId, otherRecruiter.token)).status)
    const ownPut = await put(jobId, otherRecruiter.token, {
      title: `${TAG} pelo responsável`,
      recruiter_id: otherRecruiter.id,
    })
    check('PUT · Recrutador responsável', 200, ownPut.status)
    const reassign = await put(jobId, otherRecruiter.token, { title: `${TAG} x`, recruiter_id: recruiter.id })
    check('Recrutador não transfere vaga a outro', 403, reassign.status)
    check('Transferência negada não altera nada', [`${TAG} pelo responsável`, otherRecruiter.id], [
      (await readJob(jobId)).title,
      (await readJob(jobId)).recruiter,
    ])
    check('PATCH · Recrutador em vaga sem responsável', 200, (await patch(closedId, recruiter.token, 'reopen')).status)

    console.log('--- 6. VALIDAÇÕES ---')
    const missingId = 2147483000
    check('GET · vaga inexistente', 404, (await get(missingId, admin.token)).status)
    check('PUT · vaga inexistente', 404, (await put(missingId, admin.token, { title: `${TAG} fantasma` })).status)
    check('PATCH · vaga inexistente', 404, (await patch(missingId, admin.token, 'close')).status)
    check('GET · ID inválido', 400, (await get('12abc', admin.token)).status)

    const beforeInvalid = await readJob(jobId)
    const title = `${TAG} validação`
    const invalidBodies = {
      'título vazio': { title: '   ' },
      'título ausente': { city: 'Belém' },
      'título com 65 caracteres': { title: 'x'.repeat(65) },
      'título não textual': { title: 123 },
      'cidade com 65 caracteres': { title, city: 'x'.repeat(65) },
      'UF com 65 caracteres': { title, state: 'x'.repeat(65) },
      'número de vagas zero': { title, openings: 0 },
      'número de vagas fracionado': { title, openings: 1.5 },
      'departamento inexistente': { title, department_id: missingId },
      'recrutador inexistente': { title, recruiter_id: missingId },
      'recrutador inativo': { title, recruiter_id: inactiveUser.id },
      'status fora da lista': { title, is_public: false, status: 'Qualquer' },
      'status publicado em vaga não publicada': { title, is_public: false, status: 'Active-Share' },
    }
    for (const [label, body] of Object.entries(invalidBodies)) {
      check(`PUT recusa ${label}`, 400, (await put(jobId, admin.token, body)).status)
    }
    check('Edições recusadas não alteram a vaga', beforeInvalid, await readJob(jobId))
    check('PUT aceita título com 64 caracteres', 200, (await put(jobId, admin.token, { title: TAG.padEnd(64, 'é') })).status)
    const longCreate = await request('/api/admin/jobs', {
      method: 'POST',
      headers: auth(admin.token),
      body: { title: TAG.padEnd(65, 'x') },
    })
    check('POST recusa título com 65 caracteres', 400, longCreate.status)
    await put(jobId, admin.token, { title, openings: 1 })
    check('Posições disponíveis nunca negativas', 0, (await readJob(jobId)).openings_available)

    console.log('--- 7. SEM AUTENTICAÇÃO ---')
    check('GET · Visitante', 401, (await get(jobId)).status)
    check('PUT · Visitante', 401, (await put(jobId, null, { title })).status)
    check('PATCH · Visitante', 401, (await patch(jobId, null, 'close')).status)

    check('Total de vagas da suíte (3 criadas, nenhuma a mais)', 3, await countJobs())

    console.log('--- 8. CRIAÇÃO PELA API E PUBLICAÇÃO NO PORTAL ---')
    const create = async (token, body) => {
      const res = await request('/api/admin/jobs', { method: 'POST', headers: auth(token), body })
      if (res.body?.joborder_id) jobIds.push(res.body.joborder_id)
      return res
    }
    const publication = async (id) => {
      const row = await readJob(id)
      return [row?.status, row?.public]
    }
    const listedOnPortal = async (id) => {
      const res = await request(`/api/jobs?q=${encodeURIComponent(TAG)}`)
      return (res.body?.jobs || []).some((job) => job.joborder_id === id)
    }
    const portalDetail = async (id) => (await request(`/api/jobs/${id}`)).status
    const applyTo = async (id) =>
      (
        await request('/api/apply', {
          method: 'POST',
          body: {
            name: 'Candidato Ficticio',
            email: `editjob.apply.${RUN_ID}@example.com`,
            phone: '94999990000',
            joborder_id: id,
            consent_lgpd: true,
          },
        })
      ).status

    const hidden = await create(admin.token, { title: `${TAG} oculta`, is_public: false })
    check('POST is_public:false sem status · 201', 201, hidden.status)
    check('POST is_public:false sem status · fica pausada, não publicada', ['On Hold', 0], await publication(hidden.body?.joborder_id))
    check('POST is_public:false · fora da lista do portal', false, await listedOnPortal(hidden.body?.joborder_id))
    check('POST is_public:false · detalhe público 404', 404, await portalDetail(hidden.body?.joborder_id))
    check('POST is_public:false · candidatura recusada', 409, await applyTo(hidden.body?.joborder_id))

    const published = await create(admin.token, { title: `${TAG} padrão` })
    check('POST sem is_public nem status · publicada (padrão do formulário)', ['Active-Share', 1], await publication(published.body?.joborder_id))
    check('POST publicada · aparece no portal', true, await listedOnPortal(published.body?.joborder_id))

    const closedCreate = await create(admin.token, { title: `${TAG} encerrada`, status: 'Closed' })
    check('POST status Closed · não publicada', ['Closed', 0], await publication(closedCreate.body?.joborder_id))
    check(
      'POST is_public:false + Active-Share · 400',
      400,
      (await create(admin.token, { title: `${TAG} x`, is_public: false, status: 'Active-Share' })).status
    )
    check('POST is_public inválido · 400', 400, (await create(admin.token, { title: `${TAG} x`, is_public: 'sim' })).status)
    check('POST status inválido · 400', 400, (await create(admin.token, { title: `${TAG} x`, status: 'Publicada' })).status)
    check('POST número de vagas 0 · 400', 400, (await create(admin.token, { title: `${TAG} x`, openings: 0 })).status)
    check(
      'POST departamento inexistente · 400',
      400,
      (await create(admin.token, { title: `${TAG} x`, department_id: 999999999 })).status
    )
    check(
      'POST recrutador inativo · 400',
      400,
      (await create(admin.token, { title: `${TAG} x`, recruiter_id: inactiveUser.id })).status
    )
    check(
      'POST recrutador atribuindo vaga a outro recrutador · 403',
      403,
      (await create(recruiter.token, { title: `${TAG} x`, recruiter_id: otherRecruiter.id })).status
    )
    const own = await create(recruiter.token, { title: `${TAG} própria`, department_id: deptA })
    check('POST recrutador · vaga fica com ele mesmo', [201, recruiter.id], [own.status, (await readJob(own.body?.joborder_id))?.recruiter])
    check(
      'POST Administrador atribui a outro recrutador',
      otherRecruiter.id,
      (await readJob((await create(admin.token, { title: `${TAG} atribuída`, recruiter_id: otherRecruiter.id })).body?.joborder_id))?.recruiter
    )

    // Vagas vindas do OpenCATS: segue a regra da página de carreiras do OpenCATS
    const ocActive = await createJob('opencats ativa', { status: 'Active', public: 1 })
    const ocClosed = await createJob('opencats encerrada', { status: 'Closed', public: 1 })
    const ocHidden = await createJob('opencats oculta', { status: 'Active', public: 1, is_admin_hidden: 1 })
    check('OpenCATS ativa e pública · aparece no portal', true, await listedOnPortal(ocActive))
    check('OpenCATS encerrada mas pública · fora do portal', [false, 404, 409], [
      await listedOnPortal(ocClosed),
      await portalDetail(ocClosed),
      await applyTo(ocClosed),
    ])
    check('OpenCATS oculta pelo administrador · fora do portal', false, await listedOnPortal(ocHidden))
  } finally {
    // Teardown: somente os registros criados por esta execução
    const ids = (list) => (list.length ? list : [0])
    try {
      for (const table of ['activity', 'candidate_joborder_status_history', 'candidate_joborder']) {
        await db.query(`DELETE FROM ${table} WHERE joborder_id IN (?)`, [ids(jobIds)])
      }
      await db.query('DELETE FROM joborder WHERE joborder_id IN (?) OR title LIKE ?', [ids(jobIds), `${TAG}%`])
      await db.query('DELETE FROM company_department WHERE company_department_id IN (?)', [ids(departmentIds)])
      await db.query('DELETE FROM candidate WHERE candidate_id = ?', [candidateId || 0])
      await db.query('DELETE FROM user WHERE user_id IN (?)', [ids(userIds)])
    } catch (cleanErr) {
      console.warn('Aviso de limpeza de teste:', cleanErr.message)
    }
    await db.end()
  }

  console.log('\n======================================================================')
  console.log('RESUMO — EDIÇÃO DE VAGAS:')
  console.log('======================================================================')
  console.table(results.map(({ test, status }) => ({ test, status })))

  const failures = results.filter((r) => r.status !== 'APROVADO')
  for (const { test, esperado, obtido } of failures) {
    console.log(`FALHA: ${test}\n  esperado: ${JSON.stringify(esperado)}\n  obtido:   ${JSON.stringify(obtido)}`)
  }
  console.log(
    `\nStatus Geral: ${failures.length ? `❌ ${failures.length} FALHA(S)` : `✅ 100% APROVADO (${results.length})`}\n`
  )
  if (failures.length) process.exit(1)
}

run().catch((err) => {
  console.error('Erro fatal na suíte de edição de vagas:', err)
  process.exit(1)
})
