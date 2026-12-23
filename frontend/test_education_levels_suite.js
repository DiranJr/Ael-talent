/**
 * A&L Talent — Suíte dos níveis de escolaridade
 *
 * Confere, pela API e no banco (OpenCATS), os níveis básicos de escolaridade:
 *  1. Cadastro/candidatura com Ensino Fundamental Incompleto, sem curso e sem data de conclusão.
 *  2. Cadastro com Ensino Fundamental Completo e com Ensino Médio Incompleto.
 *  3. Edição do perfil: a escolaridade alterada é persistida (lista e campo do OpenCATS).
 *  4. Sem formação informada, nenhum nível é escolhido sozinho (antes: "Superior Completo").
 *  5. Filtros do RH por grupo e por nível, com os valores antigos equivalentes.
 *  6. Valor antigo "Ensino Fundamental" preservado, sem virar completo/incompleto.
 *  7. Escolaridade alterada pelo RH no OpenCATS aparece no perfil; cadastro só do OpenCATS mantém o nível.
 *  8. Formações malformadas não derrubam o cadastro; filtro com curinga não traz todos.
 *  9. Migração 008: lista do dropdown "Escolaridade" do OpenCATS com os níveis básicos.
 *
 * Usa somente dados fictícios (@teste.invalid) e remove o que criou.
 */

import mysql from 'mysql2/promise'
import { API_URL, TEST_DB } from './test_env.js'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const RUN_ID = Date.now()
const TAG = `edu${RUN_ID}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const RH = { username: 'recrutador.homolog', password: 'HomologRH2026!' }
const PASSWORD = 'SenhaEscolaridade2026!'

const pad = (head, size = 2048) => Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, size - head.length), 0x20)])
const PDF = { data: pad('%PDF-1.4\n% curriculo ficticio\n'), type: 'application/pdf', name: 'curriculo.pdf' }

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
    const res = await fetch(`${API_URL}${urlPath}`, { method, headers, body: json !== undefined ? JSON.stringify(json) : body })
    const text = await res.text()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch (_) {}
    return { status: res.status, body: parsed }
  } catch (err) {
    return { status: 0, error: err.cause?.code || err.message }
  }
}

async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DOS NÍVEIS DE ESCOLARIDADE — A&L TALENT (${API_URL})`)
  console.log('======================================================================\n')

  const results = []
  const check = (name, expected, got) => {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }

  const db = await mysql.createConnection(TEST_DB)
  const created = { candidates: [], jobs: [] }
  let seq = 0
  const newEmail = () => `${TAG}_${++seq}@teste.invalid`
  const findCandidate = async (email) =>
    (await db.query('SELECT candidate_id FROM candidate WHERE email1 = ?', [email]))[0][0]?.candidate_id || null
  const extra = async (id, field) =>
    (
      await db.query('SELECT value FROM extra_field WHERE data_item_id = ? AND data_item_type = 100 AND field_name = ?', [
        id,
        field,
      ])
    )[0][0]?.value ?? null
  const fields = (email, more = {}) => ({
    first_name: 'Escolaridade',
    last_name: TAG,
    email,
    phone: '11999990000',
    city: 'Parauapebas',
    state: 'PA',
    interest_area: 'Operacional',
    desired_role: 'Ajudante de obras',
    notes: 'Cadastro fictício da suíte de escolaridade.',
    consent_lgpd: 'true',
    password: PASSWORD,
    ...more,
  })
  const register = async (educations, more = {}, token) => {
    const email = more.email || newEmail()
    const payload = { ...more, email }
    if (educations !== undefined) payload.educations = JSON.stringify(educations)
    const res = await call('/api/talent-pool/register', {
      method: 'POST',
      token,
      body: form(fields(email, payload), token ? [] : [['resume', PDF]]),
    })
    await sleep(150)
    const id = await findCandidate(email)
    if (id && !created.candidates.includes(id)) created.candidates.push(id)
    return { res, email, id, token: res.body?.token || token }
  }
  const me = async (token) => (await call('/api/talent-pool/me', { token })).body?.candidate
  const insertCandidate = async (escolaridade, formacoes) => {
    const email = newEmail()
    const [r] = await db.query(
      `INSERT INTO candidate (first_name, last_name, email1, phone_cell, city, state, source, date_created, date_modified,
         entered_by, owner, is_hot, is_active)
       VALUES ('Legado', ?, ?, '11988880000', 'Parauapebas', 'PA', 'Teste', NOW(), NOW(), 1, 1, 0, 1)`,
      [TAG, email]
    )
    const id = r.insertId
    created.candidates.push(id)
    const put = (field, value) =>
      db.query('INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, ?, ?, 0, 100)', [
        id,
        field,
        value,
      ])
    if (escolaridade !== null) await put('Escolaridade', escolaridade)
    if (formacoes) await put('Formacao Academica', JSON.stringify(formacoes))
    return id
  }

  try {
    const rhToken = (await call('/api/admin/login', { method: 'POST', json: RH })).body?.token
    if (!rhToken) throw new Error('Login do RH de homologação falhou (recrutador.homolog).')
    const rhList = async (education) => {
      const qs = new URLSearchParams({ search: TAG, limit: '100' })
      if (education !== undefined) qs.set('education', education)
      const r = await call(`/api/talent-pool/candidates?${qs}`, { token: rhToken })
      return { status: r.status, ids: (r.body?.candidates || []).map((c) => c.candidate_id).sort((a, b) => a - b), body: r.body }
    }
    const rhDetail = async (id) => (await call(`/api/talent-pool/candidates/${id}`, { token: rhToken })).body?.candidate

    // ---------- 1. Fundamental Incompleto, sem curso e sem data, candidatando-se a uma vaga ----------
    console.log('--- Bloco 1: Ensino Fundamental Incompleto (candidatura) ---')
    const [job] = await db.query(
      `INSERT INTO joborder SET title = ?, description = 'Vaga fictícia', status = 'Active-Share', public = 1, company_id = 2,
         date_created = NOW(), date_modified = NOW()`,
      [`${TAG} ajudante`]
    )
    created.jobs.push(job.insertId)
    const fundInc = await register(
      [{ level: 'Ensino Fundamental Incompleto', course: '', institution: '', year: '', status: 'Concluído' }],
      { job_id: job.insertId }
    )
    check('1a. cadastro com Fundamental Incompleto aceito', true, [200, 201].includes(fundInc.res.status))
    check('1b. campo Escolaridade do OpenCATS', 'Ensino Fundamental Incompleto', await extra(fundInc.id, 'Escolaridade'))
    const fundIncList = JSON.parse((await extra(fundInc.id, 'Formacao Academica')) || '[]')
    check('1c. situação coerente com o nível (Incompleto, não Concluído)', 'Incompleto', fundIncList[0]?.status)
    check('1d. sem curso e sem data de conclusão', ['', ''], [fundIncList[0]?.course, fundIncList[0]?.year])
    const [applied] = await db.query('SELECT COUNT(*) AS n FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?', [
      fundInc.id,
      job.insertId,
    ])
    check('1e. candidatura registrada (o nível não impede a candidatura)', 1, Number(applied[0].n))

    // ---------- 2. Fundamental Completo e Médio Incompleto ----------
    console.log('--- Bloco 2: Ensino Fundamental Completo e Ensino Médio Incompleto ---')
    const fundComp = await register([{ level: 'Ensino Fundamental Completo', course: '', institution: 'E.E. Fictícia', year: '' }])
    check('2a. cadastro com Fundamental Completo aceito', true, [200, 201].includes(fundComp.res.status))
    check('2b. Escolaridade = Ensino Fundamental Completo', 'Ensino Fundamental Completo', await extra(fundComp.id, 'Escolaridade'))
    check(
      '2c. situação Concluído',
      'Concluído',
      JSON.parse((await extra(fundComp.id, 'Formacao Academica')) || '[]')[0]?.status
    )
    const medInc = await register([{ level: 'Ensino Médio Incompleto', course: '', institution: '', year: '' }])
    check('2d. cadastro com Médio Incompleto aceito', true, [200, 201].includes(medInc.res.status))
    check('2e. Escolaridade = Ensino Médio Incompleto', 'Ensino Médio Incompleto', await extra(medInc.id, 'Escolaridade'))
    const medIncMe = await me(medInc.token)
    check('2f. perfil do candidato devolve o nível salvo', 'Ensino Médio Incompleto', medIncMe?.educations?.[0]?.level)

    // ---------- 3. Edição do perfil ----------
    console.log('--- Bloco 3: edição e persistência ---')
    const edit = await register(
      [
        { level: 'Ensino Médio Completo', course: '', institution: 'E.E. Fictícia', year: '12/2024' },
        { level: 'Técnico em Andamento', course: 'Edificações', institution: 'SENAI', year: '' },
      ],
      { email: medInc.email },
      medInc.token
    )
    check('3a. edição aceita', true, [200, 201].includes(edit.res.status))
    check('3b. Escolaridade atualizada no OpenCATS', 'Ensino Médio Completo', await extra(medInc.id, 'Escolaridade'))
    const edited = await me(medInc.token)
    check(
      '3c. formações persistidas na ordem, com situação coerente',
      [
        ['Ensino Médio Completo', 'Concluído'],
        ['Técnico em Andamento', 'Em andamento'],
      ],
      (edited?.educations || []).map((e) => [e.level, e.status])
    )

    // ---------- 4. Sem formação: nada escolhido automaticamente ----------
    console.log('--- Bloco 4: sem pré-seleção de Superior Completo ---')
    const noEdu = await register([])
    const noEduMe = await me(noEdu.token)
    check('4a. cadastro sem formação aceito', true, [200, 201].includes(noEdu.res.status))
    check('4b. perfil sem nível escolhido (não "Superior Completo")', '', noEduMe?.educations?.[0]?.level)
    check('4c. Escolaridade não gravada', null, await extra(noEdu.id, 'Escolaridade'))

    // ---------- 5/6. Filtros do RH e valores antigos ----------
    console.log('--- Blocos 5 e 6: filtros do RH e valores antigos ---')
    const legacyFund = await insertCandidate('Ensino Fundamental', [{ level: 'Ensino Fundamental', status: 'Concluído' }])
    const legacySup = await insertCandidate('Superior Cursando', [{ level: 'Superior Cursando', course: 'Direito' }])
    // Texto livre fora da lista (importação/OpenCATS): entra no grupo, não no nível específico
    const freeText = await insertCandidate('Ensino Superior Completo', null)
    const sorted = (...ids) => ids.sort((a, b) => a - b)

    const all = await rhList()
    check('5a. lista do RH responde', 200, all.status)
    check(
      '5b. grupo Ensino Fundamental inclui completo, incompleto e o antigo',
      sorted(fundInc.id, fundComp.id, legacyFund),
      (await rhList('grupo:fundamental')).ids
    )
    check('5c. nível Fundamental Incompleto', [fundInc.id], (await rhList('Ensino Fundamental Incompleto')).ids)
    check('5d. nível Fundamental Completo (o antigo não entra)', [fundComp.id], (await rhList('Ensino Fundamental Completo')).ids)
    check('5e. grupo Ensino Médio', [medInc.id], (await rhList('grupo:medio')).ids)
    check('5f. nível Superior em Andamento inclui o antigo "Superior Cursando"', [legacySup], (await rhList('Superior em Andamento')).ids)
    check('5g. filtro antigo "Superior" continua funcionando', sorted(legacySup, freeText), (await rhList('Superior')).ids)
    check('5i. grupo Ensino Superior acha texto livre', sorted(legacySup, freeText), (await rhList('grupo:superior')).ids)
    check('5j. nível Superior Completo não pega texto livre', [], (await rhList('Superior Completo')).ids)
    const row = (await rhList()).body?.candidates?.find((c) => c.candidate_id === fundInc.id)
    check('5h. coluna de escolaridade do RH', 'Ensino Fundamental Incompleto', row?.education_level)

    const legacyDetail = await rhDetail(legacyFund)
    check('6a. valor antigo preservado no detalhe do RH', 'Ensino Fundamental', legacyDetail?.extra_fields?.Escolaridade)
    check('6b. formação antiga sem virar completa/incompleta', 'Ensino Fundamental', legacyDetail?.educations?.[0]?.level)
    check(
      '6c. banco intacto após as leituras',
      'Ensino Fundamental',
      await extra(legacyFund, 'Escolaridade')
    )

    // ---------- 7. Integração com o OpenCATS ----------
    console.log('--- Bloco 7: integração com o OpenCATS ---')
    const opencatsOnly = await insertCandidate('Ensino Médio Completo', null)
    check('7a. cadastro só do OpenCATS mantém o nível', 'Ensino Médio Completo', (await rhDetail(opencatsOnly))?.educations?.[0]?.level)
    await db.query(
      "UPDATE extra_field SET value = 'Ensino Fundamental Incompleto' WHERE data_item_id = ? AND data_item_type = 100 AND field_name = 'Escolaridade'",
      [medInc.id]
    )
    const afterRh = await me(medInc.token)
    check(
      '7b. alteração do RH no OpenCATS aparece no perfil, com a situação do nível',
      ['Ensino Fundamental Incompleto', 'Incompleto'],
      [afterRh?.educations?.[0]?.level, afterRh?.educations?.[0]?.status]
    )
    check('7c. demais formações preservadas', 'Técnico em Andamento', afterRh?.educations?.[1]?.level)

    // ---------- 8. Entradas malformadas ----------
    console.log('--- Bloco 8: entradas malformadas ---')
    const weird = await register([{ level: { $gt: '' }, course: ['x'] }, 'texto', null, { level: 'Ensino Médio Completo' }])
    check('8a. formações malformadas não derrubam o cadastro', true, [200, 201].includes(weird.res.status))
    check(
      '8b. só textos são gravados',
      [{ level: 'Ensino Médio Completo', course: '', institution: '', year: '', status: 'Concluído' }],
      JSON.parse((await extra(weird.id, 'Formacao Academica')) || '[]')
    )
    check('8c. filtro com curinga "%" não traz todos', [], (await rhList('%')).ids)
    const blankFirst = await register([{ level: '', course: '', institution: '', year: '' }, { level: 'Ensino Médio Incompleto' }])
    check('8e. formação em branco descartada: a preenchida vira a principal', 'Ensino Médio Incompleto', await extra(blankFirst.id, 'Escolaridade'))
    const arr = await call(`/api/talent-pool/candidates?search=${TAG}&education=a&education=b`, { token: rhToken })
    check('8d. filtro repetido na URL não gera erro', 200, arr.status)

    // ---------- 9. Migração 008 ----------
    console.log('--- Bloco 9: migração 008 (dropdown do OpenCATS) ---')
    const [[settings]] = await db.query(
      "SELECT extra_field_options AS o FROM extra_field_settings WHERE data_item_type = 100 AND field_name = 'Escolaridade'"
    )
    const options = String(settings?.o || '')
      .split(',')
      .map((o) => decodeURIComponent(o.replace(/\+/g, ' ')))
    check('9a. níveis básicos no início da lista do OpenCATS', [
      'Ensino Fundamental Incompleto',
      'Ensino Fundamental Completo',
      'Ensino Médio Incompleto',
      'Ensino Médio Completo',
    ], options.slice(0, 4))
    check('9b. técnico, superior e pós preservados', true, ['Técnico Completo', 'Superior Completo', 'Pós-Graduação / MBA', 'Mestrado / Doutorado'].every((o) => options.includes(o)))
    check('9c. sem itens repetidos', options.length, new Set(options).size)
  } catch (err) {
    console.error('❌ Erro inesperado na suíte:', err)
    results.push({ test: 'execução da suíte', esperado: 'sem exceção', obtido: err.message, status: 'FALHOU' })
  } finally {
    for (const id of created.candidates) {
      await db.query('DELETE FROM candidate_joborder WHERE candidate_id = ?', [id])
      await db.query('DELETE FROM extra_field WHERE data_item_id = ? AND data_item_type = 100', [id])
      await db.query('DELETE FROM attachment WHERE data_item_id = ? AND data_item_type = 100', [id])
      await db.query('DELETE FROM activity WHERE data_item_id = ? AND data_item_type = 100', [id])
      await db.query('DELETE FROM candidate_auth WHERE candidate_id = ?', [id])
      await db.query('DELETE FROM candidate WHERE candidate_id = ?', [id])
    }
    for (const id of created.jobs) await db.query('DELETE FROM joborder WHERE joborder_id = ?', [id])
    await db.end()
  }

  console.log('\n')
  console.table(results.map(({ test, status }) => ({ test, status })))
  const failures = results.filter((r) => r.status !== 'APROVADO')
  for (const f of failures) console.log(`❌ ${f.test}\n   esperado: ${JSON.stringify(f.esperado)}\n   obtido:   ${JSON.stringify(f.obtido)}`)
  console.log(`\n${results.length - failures.length}/${results.length} verificações aprovadas.`)
  if (failures.length) process.exit(1)
  process.exit(0)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
