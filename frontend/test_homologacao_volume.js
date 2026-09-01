/**
 * A&L Talent — Homologação Local: Teste de Volume/Performance
 * Gera dados sintéticos (nunca reais) e mede tempos de resposta dos endpoints
 * mais usados pelo RH sob carga de dados.
 */
import http from 'http'
import mysql from 'mysql2/promise'

const BASE_URL = 'http://localhost:3001'

async function request(urlPath, options = {}) {
  const url = new URL(`${BASE_URL}${urlPath}`)
  const headers = { ...(options.headers || {}) }
  if (options.body) headers['Content-Type'] = 'application/json'
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const req = http.request(url, { method: options.method || 'GET', headers }, (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => {
        let body
        try {
          body = JSON.parse(data)
        } catch {
          body = data
        }
        resolve({ status: res.statusCode, body, ms: Date.now() - start })
      })
    })
    req.on('error', reject)
    if (options.body) req.write(JSON.stringify(options.body))
    req.end()
  })
}

async function getDb() {
  return mysql.createConnection({ host: 'localhost', port: 3306, user: 'ael_dev', password: 'ael_dev_2024', database: 'cats' })
}

async function run() {
  console.log('======================================================================')
  console.log('HOMOLOGAÇÃO LOCAL — TESTE DE VOLUME / PERFORMANCE (dados sintéticos)')
  console.log('======================================================================\n')

  const db = await getDb()
  const results = []
  const TAG = 'volhomolog'

  const tokenRes = await request('/api/admin/login', { method: 'POST', body: { username: 'admin', password: 'admin' } })
  const token = tokenRes.body?.token

  try {
    // ─── Gera 100 vagas ─────────────────────────────────────────────
    console.log('Gerando 100 vagas sintéticas...')
    const jobTitles = ['Assistente Administrativo', 'Analista Fiscal', 'Técnico de Segurança', 'Engenheiro Civil', 'Operador de Equipamentos']
    const jobValues = []
    for (let i = 0; i < 100; i++) {
      jobValues.push([
        `${jobTitles[i % jobTitles.length]} [${TAG}-${i}]`,
        'Vaga sintética de homologação',
        'Full Time',
        'Active-Share',
        1,
        1,
        'Parauapebas',
        'PA',
        'BR',
        2,
        1,
        1,
        1,
        1,
      ])
    }
    await db.query(
      `INSERT INTO joborder (title, description, type, status, is_hot, public, city, state, country, company_id, openings, openings_available, entered_by, owner, date_created, date_modified)
       VALUES ${jobValues.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())').join(',')}`,
      jobValues.flat()
    )

    // ─── Gera 1000 candidatos sintéticos ────────────────────────────
    console.log('Gerando 1.000 candidatos sintéticos...')
    const BATCH = 200
    for (let batch = 0; batch < 5; batch++) {
      const values = []
      for (let i = 0; i < BATCH; i++) {
        const n = batch * BATCH + i
        values.push([`Sintetico${n}`, `${TAG}${n}`, `${TAG}.${n}@teste.local`, `9499900${String(n).padStart(4, '0')}`, 'Parauapebas', 'PA', 1])
      }
      await db.query(
        `INSERT INTO candidate (first_name, last_name, email1, phone_cell, city, state, is_active) VALUES ${values.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(',')}`,
        values.flat()
      )
    }

    // ─── Gera ~2000 candidaturas ligando candidatos a vagas ─────────
    console.log('Gerando ~2.000 candidaturas sintéticas...')
    const [cands] = await db.query(`SELECT candidate_id FROM candidate WHERE email1 LIKE '${TAG}.%@teste.local'`)
    const [jobs] = await db.query(`SELECT joborder_id FROM joborder WHERE title LIKE '%[${TAG}-%]'`)
    const appValues = []
    for (let i = 0; i < cands.length; i++) {
      const job1 = jobs[i % jobs.length]
      const job2 = jobs[(i + 7) % jobs.length]
      appValues.push([cands[i].candidate_id, job1.joborder_id, 100])
      if (job2.joborder_id !== job1.joborder_id) appValues.push([cands[i].candidate_id, job2.joborder_id, 100])
    }
    for (let i = 0; i < appValues.length; i += 500) {
      const chunk = appValues.slice(i, i + 500)
      await db.query(
        `INSERT INTO candidate_joborder (candidate_id, joborder_id, status, date_created, date_modified) VALUES ${chunk.map(() => '(?, ?, ?, NOW(), NOW())').join(',')}`,
        chunk.flat()
      )
    }

    const [[totalCands]] = await db.query('SELECT COUNT(*) as c FROM candidate')
    const [[totalJobs]] = await db.query('SELECT COUNT(*) as c FROM joborder')
    const [[totalApps]] = await db.query('SELECT COUNT(*) as c FROM candidate_joborder')
    console.log(`Volume total no banco agora: ${totalCands.c} candidatos, ${totalJobs.c} vagas, ${totalApps.c} candidaturas.\n`)

    // ─── Mede tempos de resposta sob esse volume ────────────────────
    console.log('--- Medindo tempos de resposta ---')
    const authHeader = { Authorization: `Bearer ${token}` }

    const dashboardStats = await request('/api/admin/stats', { headers: authHeader })
    results.push({ endpoint: 'GET /api/admin/stats (dashboard)', ms: dashboardStats.ms, status: dashboardStats.status })

    const jobsList = await request('/api/admin/jobs', { headers: authHeader })
    results.push({ endpoint: 'GET /api/admin/jobs (100+ vagas)', ms: jobsList.ms, status: jobsList.status })

    const candidatesList = await request('/api/admin/candidates', { headers: authHeader })
    results.push({ endpoint: 'GET /api/admin/candidates (1a página)', ms: candidatesList.ms, status: candidatesList.status })

    const talentPoolSearch = await request(`/api/talent-pool/candidates?search=${TAG}`, { headers: authHeader })
    results.push({ endpoint: `GET /api/talent-pool/candidates?search=${TAG}`, ms: talentPoolSearch.ms, status: talentPoolSearch.status })

    const publicJobs = await request('/api/jobs')
    results.push({ endpoint: 'GET /api/jobs (portal público, sem auth)', ms: publicJobs.ms, status: publicJobs.status })

    const oneCandidate = await request(`/api/admin/candidates/${cands[500].candidate_id}`, { headers: authHeader })
    results.push({ endpoint: 'GET /api/admin/candidates/:id (detalhe)', ms: oneCandidate.ms, status: oneCandidate.status })

    console.table(results)
    const slow = results.filter((r) => r.ms > 1000)
    console.log(`\nEndpoints acima de 1000ms: ${slow.length ? slow.map((s) => s.endpoint).join(', ') : 'nenhum'}`)
    console.log('VOLUME_JSON_START')
    console.log(JSON.stringify({ totalCands: totalCands.c, totalJobs: totalJobs.c, totalApps: totalApps.c, results }, null, 2))
    console.log('VOLUME_JSON_END')
  } finally {
    console.log('\n--- Limpando dados sintéticos ---')
    const [cands2] = await db.query(`SELECT candidate_id FROM candidate WHERE email1 LIKE '${TAG}.%@teste.local'`)
    const ids = cands2.map((c) => c.candidate_id)
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500)
      await db.query(`DELETE FROM candidate_joborder_status_history WHERE candidate_id IN (?)`, [chunk])
      await db.query(`DELETE FROM candidate_joborder WHERE candidate_id IN (?)`, [chunk])
      await db.query(`DELETE FROM candidate WHERE candidate_id IN (?)`, [chunk])
    }
    const [jobs2] = await db.query(`SELECT joborder_id FROM joborder WHERE title LIKE '%[${TAG}-%]'`)
    const jobIds = jobs2.map((j) => j.joborder_id)
    if (jobIds.length) {
      await db.query(`DELETE FROM candidate_joborder_status_history WHERE joborder_id IN (?)`, [jobIds])
      await db.query(`DELETE FROM candidate_joborder WHERE joborder_id IN (?)`, [jobIds])
      await db.query(`DELETE FROM joborder WHERE joborder_id IN (?)`, [jobIds])
    }
    const [[remainingCands]] = await db.query(`SELECT COUNT(*) as c FROM candidate WHERE email1 LIKE '${TAG}.%@teste.local'`)
    const [[remainingJobs]] = await db.query(`SELECT COUNT(*) as c FROM joborder WHERE title LIKE '%[${TAG}-%]'`)
    console.log(`Restante após limpeza: ${remainingCands.c} candidatos, ${remainingJobs.c} vagas (deve ser 0/0).`)
    await db.end()
  }
}

run().catch((err) => {
  console.error('ERRO FATAL:', err)
  process.exit(1)
})
