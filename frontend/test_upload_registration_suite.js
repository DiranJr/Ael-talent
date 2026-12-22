/**
 * A&L Talent — Suíte de upload do cadastro/candidatura pelo Banco de Talentos
 *
 * Hotfix "Envie apenas um arquivo por vez.": /api/talent-pool/register aceita foto e
 * currículo na mesma requisição (no máximo 1 de cada), enquanto as rotas de arquivo
 * único continuam limitadas a 1 arquivo.
 *
 * Cobre: sem arquivos, só foto, só currículo, foto + currículo, PDF/DOC/DOCX, arquivo
 * acima do limite, arquivo repetido, campo inesperado, tipo errado por campo, assinatura
 * inválida, candidatura vinculada a vaga, atualização de perfil existente (com remoção
 * dos arquivos antigos) e ausência de arquivos órfãos em disco a cada recusa.
 *
 * Usa somente dados fictícios (e-mails @teste.invalid) e remove tudo ao final.
 * Requer a API em NODE_ENV=test e UPLOAD_PATH igual ao da API.
 */

import fs from 'node:fs'
import path from 'node:path'
import mysql from 'mysql2/promise'
import { API_URL, TEST_DB } from './test_env.js'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const RUN_ID = Date.now()
const UPLOAD_DIR = process.env.UPLOAD_PATH ? path.resolve(process.env.UPLOAD_PATH) : null
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ─── Arquivos fictícios com assinatura binária real ──────────────────────────
const pad = (head, size = 2048) => Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, size - head.length), 0x20)])
const FILES = {
  pdf: () => ({ data: pad('%PDF-1.4\n% curriculo ficticio\n'), type: 'application/pdf', name: 'curriculo.pdf' }),
  doc: () => ({
    data: pad([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    type: 'application/msword',
    name: 'curriculo.doc',
  }),
  docx: () => ({
    data: pad(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml word/document.xml')])),
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    name: 'curriculo.docx',
  }),
  jpg: () => ({ data: pad([0xff, 0xd8, 0xff, 0xe0]), type: 'image/jpeg', name: 'foto.jpg' }),
  png: () => ({ data: pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), type: 'image/png', name: 'foto.png' }),
  bigPdf: () => ({ data: pad('%PDF-1.4\n', 5 * 1024 * 1024 + 1024), type: 'application/pdf', name: 'grande.pdf' }),
  bigJpg: () => ({ data: pad([0xff, 0xd8, 0xff, 0xe0], 5 * 1024 * 1024 + 1024), type: 'image/jpeg', name: 'grande.jpg' }),
  fakePdf: () => ({ data: pad('isto nao e um pdf'), type: 'application/pdf', name: 'falso.pdf' }),
  fakeJpg: () => ({ data: pad('isto nao e uma imagem'), type: 'image/jpeg', name: 'falsa.jpg' }),
  exe: () => ({ data: pad('MZ'), type: 'application/x-msdownload', name: 'programa.exe' }),
}

function form(fields, files = []) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(fields)) fd.append(key, String(value))
  for (const [field, file] of files) fd.append(field, new Blob([file.data], { type: file.type }), file.name)
  return fd
}

async function call(urlPath, { method = 'GET', token, body } = {}) {
  const headers = { ...BYPASS }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${API_URL}${urlPath}`, { method, headers, body })
  let json = null
  try {
    json = await res.json()
  } catch (_) {}
  return { status: res.status, body: json }
}

const listUploads = () => new Set(fs.readdirSync(UPLOAD_DIR))
const existsInUploads = (name) => Boolean(name) && fs.existsSync(path.join(UPLOAD_DIR, path.basename(name)))

async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DE UPLOAD DO CADASTRO / CANDIDATURA — A&L TALENT (${API_URL})`)
  console.log('======================================================================\n')

  if (!UPLOAD_DIR || !fs.existsSync(UPLOAD_DIR)) {
    console.error('❌ UPLOAD_PATH não definido ou inexistente: a suíte precisa conferir os arquivos em disco.')
    process.exit(1)
  }

  const results = []
  const check = (name, expected, got) => {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  const db = await mysql.createConnection(TEST_DB)
  const created = { candidates: [], jobs: [] }
  let seq = 0
  const newEmail = () => `upl_${RUN_ID}_${++seq}@teste.invalid`
  const baseFields = (email, extra = {}) => ({
    first_name: 'Upload',
    last_name: 'Teste',
    email,
    phone: '11999990000',
    city: 'Parauapebas',
    state: 'PA',
    consent_lgpd: 'true',
    ...extra,
  })
  const findCandidate = async (email) =>
    (await db.query('SELECT candidate_id FROM candidate WHERE email1 = ?', [email]))[0][0] || null
  const attachmentsOf = async (candidateId) => {
    const [rows] = await db.query(
      'SELECT attachment_id, stored_filename, resume, content_type, title FROM attachment WHERE data_item_type = 100 AND data_item_id = ?',
      [candidateId]
    )
    return {
      resumes: rows.filter((r) => Number(r.resume) === 1),
      photos: rows.filter((r) => r.title === 'Foto de Perfil'),
    }
  }

  /** Cadastro que deve ser aceito: confere status, linhas no banco e arquivos em disco */
  const expectAccepted = async (label, files, { resumeType = null, extra = {}, token, email: givenEmail } = {}) => {
    const email = givenEmail || newEmail(label)
    const before = listUploads()
    const res = await call('/api/talent-pool/register', { method: 'POST', token, body: form(baseFields(email, extra), files) })
    await sleep(300) // a limpeza de uploads roda ao fim da resposta
    const cand = await findCandidate(email)
    if (cand && !created.candidates.includes(cand.candidate_id)) created.candidates.push(cand.candidate_id)
    const att = cand ? await attachmentsOf(cand.candidate_id) : { resumes: [], photos: [] }
    const expectResume = files.some(([f]) => f === 'resume') ? 1 : 0
    const expectPhoto = files.some(([f]) => f === 'photo') ? 1 : 0
    check(`${label} · 200`, 200, res.status)
    check(`${label} · currículo/foto gravados no banco`, [expectResume, expectPhoto], [att.resumes.length, att.photos.length])
    const stored = [...att.resumes, ...att.photos].map((a) => a.stored_filename)
    check(`${label} · arquivos referenciados existem em disco`, true, stored.every(existsInUploads))
    if (!token) {
      const added = [...listUploads()].filter((n) => !before.has(n))
      check(`${label} · nenhum arquivo extra em disco`, expectResume + expectPhoto, added.length)
    }
    if (resumeType) check(`${label} · tipo do currículo`, resumeType, att.resumes[0]?.content_type)
    return { res, email, cand, att }
  }

  /** Cadastro que deve ser recusado: 400, mensagem, nenhum cadastro e nenhum arquivo órfão */
  const expectRejected = async (label, files, messagePart, { token, email: givenEmail, route = '/api/talent-pool/register' } = {}) => {
    const email = givenEmail || newEmail(label)
    const before = listUploads()
    const body = route === '/api/talent-pool/register' || route === '/api/apply' ? form(baseFields(email), files) : form({}, files)
    const res = await call(route, { method: 'POST', token, body })
    await sleep(300)
    check(`${label} · 400`, 400, res.status)
    const message = res.body?.error || res.body?.message || ''
    check(`${label} · mensagem adequada`, true, message.toLowerCase().includes(messagePart.toLowerCase()))
    if (route === '/api/talent-pool/register') {
      check(`${label} · sem "Envie apenas um arquivo por vez."`, false, message.includes('Envie apenas um arquivo por vez'))
    }
    const added = [...listUploads()].filter((n) => !before.has(n))
    check(`${label} · nenhum arquivo órfão em disco`, [], added)
    if (!givenEmail && route === '/api/talent-pool/register') check(`${label} · nenhum cadastro criado`, null, await findCandidate(email))
    return res
  }

  try {
    console.log('--- 1. CADASTRO PELO BANCO DE TALENTOS ---')
    await expectAccepted('Sem foto e sem currículo', [])
    await expectAccepted('Somente foto (JPG)', [['photo', FILES.jpg()]])
    await expectAccepted('Somente currículo (PDF)', [['resume', FILES.pdf()]], { resumeType: 'application/pdf' })
    await expectAccepted('Foto + currículo na mesma requisição', [
      ['photo', FILES.png()],
      ['resume', FILES.pdf()],
    ])
    await expectAccepted('Currículo DOC + foto', [
      ['resume', FILES.doc()],
      ['photo', FILES.jpg()],
    ], { resumeType: 'application/msword' })
    await expectAccepted('Currículo DOCX + foto', [
      ['resume', FILES.docx()],
      ['photo', FILES.jpg()],
    ], { resumeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })

    console.log('--- 2. CANDIDATURA VINCULADA A UMA VAGA ---')
    const [jobIns] = await db.query('INSERT INTO joborder SET ?, date_created = NOW(), date_modified = NOW()', [
      { title: `UPL ${RUN_ID} vaga`, description: 'Vaga fictícia', status: 'Active-Share', public: 1, company_id: 2 },
    ])
    created.jobs.push(jobIns.insertId)
    const linked = await expectAccepted('Candidatura com foto + currículo', [
      ['photo', FILES.jpg()],
      ['resume', FILES.pdf()],
    ], { extra: { job_id: jobIns.insertId } })
    const [pipeline] = await db.query('SELECT COUNT(*) AS n FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?', [
      linked.cand?.candidate_id || 0,
      jobIns.insertId,
    ])
    check('Candidatura com foto + currículo · vinculada à vaga', 1, Number(pipeline[0].n))
    check('Candidatura com foto + currículo · mensagem da vaga', true, String(linked.res.body?.message).includes('Candidatura para a vaga'))

    console.log('--- 3. ATUALIZAÇÃO DE PERFIL EXISTENTE ---')
    const first = await expectAccepted('Perfil inicial com foto + currículo', [
      ['photo', FILES.jpg()],
      ['resume', FILES.pdf()],
    ])
    const oldFiles = [...first.att.resumes, ...first.att.photos].map((a) => a.stored_filename)
    const update = await expectAccepted('Atualização autenticada com foto + currículo novos', [
      ['photo', FILES.png()],
      ['resume', FILES.docx()],
    ], { token: first.res.body?.token, email: first.email })
    check('Atualização · mensagem de perfil atualizado', true, String(update.res.body?.message).includes('Perfil atualizado'))
    check('Atualização · arquivos antigos removidos do disco', [false, false], oldFiles.map(existsInUploads))
    const textOnly = await call('/api/talent-pool/register', {
      method: 'POST',
      token: first.res.body?.token,
      body: form(baseFields(first.email, { desired_role: 'Engenheiro' })),
    })
    await sleep(300)
    const afterText = await attachmentsOf(first.cand?.candidate_id || 0)
    check('Salvar perfil sem arquivos · 200', 200, textOnly.status)
    check(
      'Salvar perfil sem arquivos · foto e currículo mantidos',
      [1, 1, true],
      [afterText.resumes.length, afterText.photos.length, [...afterText.resumes, ...afterText.photos].every((a) => existsInUploads(a.stored_filename))]
    )

    console.log('--- 4. ARQUIVOS RECUSADOS (SEM ÓRFÃOS) ---')
    await expectRejected('Currículo acima de 5MB', [['resume', FILES.bigPdf()]], '5MB')
    await expectRejected('Foto acima de 5MB com currículo válido', [
      ['resume', FILES.pdf()],
      ['photo', FILES.bigJpg()],
    ], '5MB')
    await expectRejected('Dois currículos', [
      ['resume', FILES.pdf()],
      ['resume', FILES.docx()],
    ], 'no máximo uma foto e um currículo')
    await expectRejected('Duas fotos', [
      ['photo', FILES.jpg()],
      ['photo', FILES.png()],
    ], 'no máximo uma foto e um currículo')
    await expectRejected('Três arquivos (foto + 2 currículos)', [
      ['photo', FILES.jpg()],
      ['resume', FILES.pdf()],
      ['resume', FILES.doc()],
    ], 'no máximo uma foto e um currículo')
    await expectRejected('Campo de arquivo inesperado', [['documento', FILES.pdf()]], 'campo inesperado')
    await expectRejected('Imagem no campo do currículo', [['resume', FILES.jpg()]], 'PDF, DOC ou DOCX')
    await expectRejected('PDF no campo da foto', [['photo', FILES.pdf()]], 'JPG, PNG ou WEBP')
    await expectRejected('Executável no campo do currículo', [['resume', FILES.exe()]], 'PDF, DOC ou DOCX')
    await expectRejected('PDF com assinatura inválida', [['resume', FILES.fakePdf()]], 'PDF')
    await expectRejected('Foto inválida junto de currículo válido', [
      ['resume', FILES.pdf()],
      ['photo', FILES.fakeJpg()],
    ], 'JPEG')

    console.log('--- 5. ROTAS DE ARQUIVO ÚNICO CONTINUAM COM 1 ARQUIVO ---')
    const token = first.res.body?.token
    await expectRejected('/photo com duas fotos', [
      ['photo', FILES.jpg()],
      ['photo', FILES.png()],
    ], 'arquivo', { token, route: '/api/talent-pool/photo' })
    await expectRejected('/resume com dois currículos', [
      ['resume', FILES.pdf()],
      ['resume', FILES.doc()],
    ], 'arquivo', { token, route: '/api/talent-pool/resume' })
    await expectRejected('/resume com foto no lugar do currículo', [['resume', FILES.jpg()]], 'PDF, DOC ou DOCX', {
      token,
      route: '/api/talent-pool/resume',
    })
    await expectRejected('/api/apply com dois currículos', [
      ['resume', FILES.pdf()],
      ['resume', FILES.docx()],
    ], 'arquivo', { route: '/api/apply' })
    const singlePhoto = await call('/api/talent-pool/photo', { method: 'POST', token, body: form({}, [['photo', FILES.jpg()]]) })
    check('/photo com uma foto · 200', 200, singlePhoto.status)
    const singleResume = await call('/api/talent-pool/resume', { method: 'POST', token, body: form({}, [['resume', FILES.pdf()]]) })
    check('/resume com um currículo · 200', 200, singleResume.status)
  } finally {
    const ids = (list) => (list.length ? list : [0])
    try {
      const [rows] = await db.query('SELECT stored_filename FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [
        ids(created.candidates),
      ])
      for (const { stored_filename } of rows) {
        if (stored_filename) fs.promises.unlink(path.join(UPLOAD_DIR, path.basename(stored_filename))).catch(() => {})
      }
      await db.query('DELETE FROM attachment WHERE data_item_type = 100 AND data_item_id IN (?)', [ids(created.candidates)])
      for (const table of ['activity', 'candidate_joborder_status_history', 'candidate_joborder']) {
        const column = table === 'activity' ? 'data_item_id' : 'candidate_id'
        await db.query(`DELETE FROM ${table} WHERE ${column} IN (?)`, [ids(created.candidates)])
      }
      await db.query('DELETE FROM extra_field WHERE data_item_type = 100 AND data_item_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM candidate_auth WHERE candidate_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM candidate WHERE candidate_id IN (?)', [ids(created.candidates)])
      await db.query('DELETE FROM joborder WHERE joborder_id IN (?)', [ids(created.jobs)])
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
  console.error('❌ Erro fatal na suíte de upload do cadastro:', err)
  process.exit(1)
})
