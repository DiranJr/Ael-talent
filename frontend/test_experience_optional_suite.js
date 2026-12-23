/**
 * A&L Talent — Suíte da experiência profissional e do resumo opcionais
 *
 * Confere, pela API e no banco (OpenCATS), que experiência e resumo são opcionais
 * e que nenhuma experiência é atribuída ao candidato sem ele informar:
 *  1. Cadastro sem experiência e sem resumo (nada inventado: sem "1 a 3 anos",
 *     sem cargo desejado como último cargo, sem cartão vazio no perfil).
 *  2. Sem experiência com resumo; com experiência sem resumo; experiência completa; várias.
 *  3. Declaração de primeiro emprego (distinta de "não informada").
 *  4. Etapa 4 toda em branco.
 *  5. Edição: remover a última experiência, remover o resumo, desmarcar primeiro emprego.
 *  6. Campos omitidos numa atualização preservam o que está salvo.
 *  7. Candidaturas sem experiência: direta, de novo candidato, de candidato logado.
 *  8. Telas e filtros de experiência do RH.
 *  9. Registros antigos preservados (datas e atividades; empresa cadastrada pelo RH).
 * 10. Dados malformados recusados sem erro interno e sem apagar nada.
 * 11. Validação no servidor, limites de tamanho e quem pode apagar (revisão de segurança).
 *
 * Usa somente dados fictícios (@teste.invalid) e remove o que criou.
 */

import mysql from 'mysql2/promise'
import { API_URL, TEST_DB } from './test_env.js'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const RUN_ID = Date.now()
const TAG = `exp${RUN_ID}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const RH = { username: 'recrutador.homolog', password: 'HomologRH2026!' }
const PASSWORD = 'SenhaExperiencia2026!'
const NO_EXPERIENCE_VALUE = 'Sem experiência (Primeiro emprego)'

const pad = (head, size = 2048) => Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, size - head.length), 0x20)])
const PDF = { data: pad('%PDF-1.4\n% curriculo ficticio\n'), type: 'application/pdf', name: 'curriculo.pdf' }

const BLANK = { role: '', company: '', start_date: '', end_date: '', is_current: true, period: 'Até o momento', activities: '' }
const EXP_A = {
  role: 'Operador de Escavadeira',
  company: 'Mineração Fictícia',
  start_date: '2020-03',
  end_date: '',
  is_current: true,
  period: '03/2020 até o momento',
  activities: 'Operação diária e checklist de segurança',
}
const EXP_B = {
  role: 'Ajudante de Obras',
  company: 'Construtora Fictícia',
  start_date: '2017-01',
  end_date: '2019-12',
  is_current: false,
  period: '01/2017 a 12/2019',
  activities: '',
}

function form(fields, files = []) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) fd.append(key, String(value))
  }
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
  console.log(`SUÍTE DA EXPERIÊNCIA E DO RESUMO OPCIONAIS — A&L TALENT (${API_URL})`)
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
  const row = async (id) =>
    (await db.query('SELECT notes, current_employer FROM candidate WHERE candidate_id = ?', [id]))[0][0] || {}
  const history = async (id) => JSON.parse((await extra(id, 'Historico Profissional')) || 'null')
  const base = (email) => ({
    first_name: 'Experiencia',
    last_name: TAG,
    email,
    phone: '11999990000',
    city: 'Parauapebas',
    state: 'PA',
    interest_area: 'Operacional',
    desired_role: 'Encarregado de Obras',
    consent_lgpd: 'true',
  })
  /** Envia o formulário do cadastro. `more.experiences` (array) vira JSON; undefined = campo omitido */
  const register = async (more = {}, token) => {
    const email = more.email || newEmail()
    const payload = { ...base(email), ...more, email }
    if (Array.isArray(payload.experiences)) payload.experiences = JSON.stringify(payload.experiences)
    if (!token) payload.password = PASSWORD
    const res = await call('/api/talent-pool/register', {
      method: 'POST',
      token,
      body: form(payload, token ? [] : [['resume', PDF]]),
    })
    await sleep(120)
    const id = await findCandidate(email)
    if (id && !created.candidates.includes(id)) created.candidates.push(id)
    return { res, email, id, token: res.body?.token || token }
  }
  const me = async (token) => (await call('/api/talent-pool/me', { token })).body?.candidate
  const ok = (r) => [200, 201].includes(r.res?.status ?? r.status)

  try {
    const rhToken = (await call('/api/admin/login', { method: 'POST', json: RH })).body?.token
    if (!rhToken) throw new Error('Login do RH de homologação falhou (recrutador.homolog).')
    const rhList = async (experience) => {
      const qs = new URLSearchParams({ search: TAG, limit: '200' })
      if (experience !== undefined) qs.set('experience', experience)
      const r = await call(`/api/talent-pool/candidates?${qs}`, { token: rhToken })
      return { status: r.status, list: r.body?.candidates || [] }
    }
    const rhIds = async (experience) =>
      (await rhList(experience)).list.map((c) => c.candidate_id).sort((a, b) => a - b)
    const rhDetail = async (id) => (await call(`/api/talent-pool/candidates/${id}`, { token: rhToken })).body?.candidate

    // ---------- 1. Sem experiência e sem resumo ----------
    console.log('--- Bloco 1: cadastro sem experiência e sem resumo ---')
    const none = await register({ experiences: [], notes: '' })
    check('1a. cadastro sem experiência e sem resumo aceito', true, ok(none))
    check('1b. nenhum histórico profissional gravado', null, await extra(none.id, 'Historico Profissional'))
    check('1c. cargo desejado não vira "Último Cargo"', null, await extra(none.id, 'Ultimo Cargo'))
    check('1d. tempo de experiência não é preenchido sozinho', null, await extra(none.id, 'Tempo de Experiencia'))
    check('1e. sem empresa atual e sem resumo no candidato', { notes: null, current_employer: null }, await row(none.id))
    const noneMe = await me(none.token)
    check(
      '1f. perfil: lista vazia, sem "1 a 3 anos", sem declaração, sem resumo',
      { experiences: [], experience_years: '', no_experience: false, notes: '' },
      {
        experiences: noneMe?.experiences,
        experience_years: noneMe?.experience_years,
        no_experience: noneMe?.no_experience,
        notes: noneMe?.notes,
      }
    )

    // ---------- 2. Combinações de experiência e resumo ----------
    console.log('--- Bloco 2: com/sem experiência e resumo ---')
    const onlyNotes = await register({ experiences: [], notes: 'Busco meu primeiro emprego na construção civil.' })
    check('2a. sem experiência, com resumo: aceito', true, ok(onlyNotes))
    check('2b. resumo gravado', 'Busco meu primeiro emprego na construção civil.', (await row(onlyNotes.id)).notes)
    check('2c. nenhuma experiência atribuída', null, await extra(onlyNotes.id, 'Historico Profissional'))

    const onlyExp = await register({ experiences: [EXP_B], notes: '' })
    check('2d. com experiência, sem resumo: aceito', true, ok(onlyExp))
    check('2e. experiência gravada como enviada', [EXP_B], await history(onlyExp.id))
    check('2f. resumo vazio não é inventado', null, (await row(onlyExp.id)).notes)
    check('2g. empresa e último cargo vêm da experiência', ['Construtora Fictícia', 'Ajudante de Obras'], [
      (await row(onlyExp.id)).current_employer,
      await extra(onlyExp.id, 'Ultimo Cargo'),
    ])

    const complete = await register({ experiences: [EXP_A], notes: 'Operador com NR-11.' })
    check('2h. experiência completa: datas e atividades preservadas no perfil', [EXP_A], (await me(complete.token))?.experiences)

    const multi = await register({ experiences: [BLANK, EXP_A, BLANK, EXP_B, BLANK] })
    check('2i. várias experiências: cartões vazios descartados, ordem mantida', [EXP_A, EXP_B], await history(multi.id))

    // ---------- 3. Primeiro emprego ----------
    console.log('--- Bloco 3: declaração de primeiro emprego ---')
    const first = await register({ experiences: [], no_experience: '1', notes: '' })
    check('3a. cadastro declarando primeiro emprego aceito', true, ok(first))
    check('3b. declaração gravada na opção do OpenCATS', NO_EXPERIENCE_VALUE, await extra(first.id, 'Tempo de Experiencia'))
    const firstMe = await me(first.token)
    check('3c. perfil distingue a declaração', [true, []], [firstMe?.no_experience, firstMe?.experiences])
    const conflict = await register({ experiences: [EXP_B], no_experience: '1' })
    check('3d. com experiência informada, a declaração não é gravada', null, await extra(conflict.id, 'Tempo de Experiencia'))
    check('3e. ... e a experiência é mantida', [EXP_B], await history(conflict.id))

    // ---------- 4. Etapa 4 toda em branco ----------
    console.log('--- Bloco 4: etapa 4 vazia ---')
    const blankStep = await register({ experiences: [BLANK], notes: '', no_experience: '0' })
    check('4a. etapa 4 em branco aceita', true, ok(blankStep))
    check('4b. cartão vazio não é gravado como experiência', null, await extra(blankStep.id, 'Historico Profissional'))
    check('4c. "não informada" não vira "sem experiência"', null, await extra(blankStep.id, 'Tempo de Experiencia'))

    // ---------- 5. Edição pelo candidato ----------
    console.log('--- Bloco 5: edição do perfil ---')
    const edit = await register({ experiences: [EXP_A], notes: 'Resumo inicial.' })
    const removeAll = await register({ email: edit.email, experiences: [], notes: 'Resumo inicial.' }, edit.token)
    check('5a. remover a última experiência: aceito', true, ok(removeAll))
    check('5b. histórico apagado', null, await extra(edit.id, 'Historico Profissional'))
    check('5c. último cargo e empresa derivados da experiência apagados', [null, null], [
      await extra(edit.id, 'Ultimo Cargo'),
      (await row(edit.id)).current_employer,
    ])
    check('5d. perfil sem experiência e sem cartão vazio', [], (await me(edit.token))?.experiences)
    const clearNotes = await register({ email: edit.email, experiences: [], notes: '' }, edit.token)
    check('5e. salvar o perfil sem resumo (remover o resumo)', [true, null], [ok(clearNotes), (await row(edit.id)).notes])
    await register({ email: edit.email, experiences: [], notes: 'Resumo novo.' }, edit.token)
    check('5f. editar o resumo', 'Resumo novo.', (await row(edit.id)).notes)

    const undeclare = await register({ email: first.email, experiences: [], no_experience: '0' }, first.token)
    check('5g. desmarcar primeiro emprego remove a declaração', [true, null], [
      ok(undeclare),
      await extra(first.id, 'Tempo de Experiencia'),
    ])
    await register({ email: first.email, experiences: [], no_experience: '1' }, first.token)
    await register({ email: first.email, experiences: [EXP_B] }, first.token)
    check('5h. informar experiência depois remove a declaração', [null, [EXP_B]], [
      await extra(first.id, 'Tempo de Experiencia'),
      await history(first.id),
    ])

    // ---------- 6. Campos omitidos preservam os dados ----------
    console.log('--- Bloco 6: atualização sem os campos de experiência e resumo ---')
    const keep = await register({ experiences: [EXP_A, EXP_B], notes: 'Resumo que deve ficar.', no_experience: '0' })
    const partial = await register({ email: keep.email, experiences: undefined, notes: undefined }, keep.token)
    check('6a. atualização sem experiências e sem resumo aceita', true, ok(partial))
    check('6b. experiências preservadas (datas e atividades)', [EXP_A, EXP_B], await history(keep.id))
    check('6c. resumo preservado', 'Resumo que deve ficar.', (await row(keep.id)).notes)
    check('6d. empresa atual preservada', 'Mineração Fictícia', (await row(keep.id)).current_employer)

    // ---------- 7. Candidaturas sem experiência ----------
    console.log('--- Bloco 7: candidaturas sem experiência ---')
    const [job] = await db.query(
      `INSERT INTO joborder SET title = ?, description = 'Vaga fictícia', status = 'Active-Share', public = 1, company_id = 2,
         date_created = NOW(), date_modified = NOW()`,
      [`${TAG} primeiro emprego`]
    )
    created.jobs.push(job.insertId)
    const applied = async (id) =>
      Number(
        (
          await db.query('SELECT COUNT(*) AS n FROM candidate_joborder WHERE candidate_id = ? AND joborder_id = ?', [
            id,
            job.insertId,
          ])
        )[0][0].n
      )

    const directEmail = newEmail()
    const direct = await call('/api/apply', {
      method: 'POST',
      body: form({
        name: `Direta ${TAG}`,
        email: directEmail,
        phone: '11977770000',
        joborder_id: job.insertId,
        city: 'Parauapebas',
        state: 'PA',
        consent_lgpd: 'true',
      }),
    })
    await sleep(120)
    const directId = await findCandidate(directEmail)
    if (directId) created.candidates.push(directId)
    check('7a. candidatura direta sem experiência', [true, 1], [[200, 201].includes(direct.status), directId ? await applied(directId) : 0])

    const newApply = await register({ experiences: [], notes: '', job_id: job.insertId })
    check('7b. novo candidato sem experiência se candidata pelo cadastro', [true, 1], [ok(newApply), await applied(newApply.id)])

    // Candidato logado, sem experiência: candidatura em 1 clique (portal / página da vaga não enviam experiências)
    const logged = await register({ experiences: [], no_experience: '1' })
    const oneClick = await register(
      { email: logged.email, job_id: job.insertId, experiences: undefined, notes: undefined },
      logged.token
    )
    check('7c. candidato logado sem experiência se candidata (1 clique)', [true, 1], [ok(oneClick), await applied(logged.id)])
    check('7d. candidatura não apaga a declaração de primeiro emprego', NO_EXPERIENCE_VALUE, await extra(logged.id, 'Tempo de Experiencia'))
    const withForm = await register({ email: none.email, experiences: [BLANK], notes: '', job_id: job.insertId }, none.token)
    check('7e. candidato do Banco de Talentos se candidata pelo formulário sem experiência', [true, 1], [
      ok(withForm),
      await applied(none.id),
    ])

    // ---------- 8. RH: telas e filtros ----------
    console.log('--- Bloco 8: telas e filtros do RH ---')
    const all = (await rhList()).list
    const byId = (id) => all.find((c) => c.candidate_id === id) || {}
    check('8a. lista do RH: sem experiência informada', { experience_years: null, no_experience: false, experiences: [] }, {
      experience_years: byId(blankStep.id).experience_years,
      no_experience: byId(blankStep.id).no_experience,
      experiences: byId(blankStep.id).experiences,
    })
    check('8b. lista do RH: declaração de primeiro emprego', true, byId(logged.id).no_experience)
    const detailNone = await rhDetail(blankStep.id)
    check('8c. detalhe do RH sem experiência inventada', [[], '', false], [
      detailNone?.experiences,
      detailNone?.experience_years,
      detailNone?.no_experience,
    ])
    check('8d. detalhe do RH com histórico completo', [EXP_A, EXP_B], (await rhDetail(keep.id))?.experiences)

    const firstJob = await rhIds('Sem experiência')
    check('8e. filtro "primeiro emprego" traz quem declarou', true, firstJob.includes(logged.id))
    check('8f. ... e não traz quem só não informou', false, firstJob.includes(blankStep.id) || firstJob.includes(none.id))
    const notInformed = await rhIds('nao-informada')
    check('8g. filtro "não informada" traz quem não informou nada', true, notInformed.includes(blankStep.id))
    check('8h. ... e não traz quem declarou nem quem tem histórico', false, [logged.id, keep.id, onlyExp.id].some((id) =>
      notInformed.includes(id)
    ))
    await db.query(
      "INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, 'Tempo de Experiencia', '1 a 3 anos', 0, 100)",
      [onlyExp.id]
    )
    await db.query(
      "INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, 'Tempo de Experiencia', 'Menos+de+1+ano', 0, 100)",
      [multi.id]
    )
    check('8i. filtro por faixa ("1 a 3 anos")', [onlyExp.id], await rhIds('1 a 3 anos'))
    check('8j. filtro "Menos de 1 ano" (também no formato do OpenCATS)', [multi.id], await rhIds('Menos de 1 ano'))
    check('8k. filtro com curinga "%" não traz todos', [], await rhIds('%'))
    const repeated = await call(`/api/talent-pool/candidates?search=${TAG}&experience=a&experience=b`, { token: rhToken })
    check('8l. filtro repetido na URL não gera erro', 200, repeated.status)

    // ---------- 9. Registros antigos ----------
    console.log('--- Bloco 9: registros antigos preservados ---')
    const legacy = await register({ experiences: [] })
    const legacyHistory = [
      { role: 'Servente', company: '', period: '2012 - 2014', activities: 'Apoio na obra' },
      { role: '', company: '', period: '', activities: '' },
    ]
    await db.query(
      "INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, 'Historico Profissional', ?, 0, 100), (?, 'Tempo de Experiencia', '5 a 10 anos', 0, 100)",
      [legacy.id, JSON.stringify(legacyHistory), legacy.id]
    )
    await db.query("UPDATE candidate SET current_employer = 'Empresa cadastrada pelo RH', notes = 'Resumo antigo' WHERE candidate_id = ?", [
      legacy.id,
    ])
    const legacyMe = await me(legacy.token)
    check('9a. histórico antigo exibido como está (cartão vazio antigo oculto)', [
      { role: 'Servente', company: '', start_date: '', end_date: '', is_current: false, period: '2012 - 2014', activities: 'Apoio na obra' },
    ], legacyMe?.experiences)
    check('9b. tempo de experiência e resumo antigos preservados', ['5 a 10 anos', 'Resumo antigo'], [
      legacyMe?.experience_years,
      legacyMe?.notes,
    ])
    check('9c. dado antigo não é reescrito ao ler', JSON.stringify(legacyHistory), await extra(legacy.id, 'Historico Profissional'))
    await register({ email: legacy.email, experiences: [] }, legacy.token)
    check('9d. ao remover as experiências, a empresa cadastrada pelo RH fica', 'Empresa cadastrada pelo RH', (await row(legacy.id)).current_employer)
    check('9e. ... e a faixa de tempo informada pelo RH também', '5 a 10 anos', await extra(legacy.id, 'Tempo de Experiencia'))

    // ---------- 10. Dados malformados ----------
    console.log('--- Bloco 10: dados malformados ---')
    const before = await history(keep.id)
    const statuses = []
    for (const bad of ['{quebrado', '"texto"', '{"role":"A"}', '[1,2]', '[null]', '[[]]', 'null']) {
      const r = await register({ email: keep.email, experiences: bad, notes: 'não deve gravar' }, keep.token)
      statuses.push(r.res.status)
    }
    check('10a. estruturas inválidas recusadas com 400 (sem erro interno)', [400, 400, 400, 400, 400, 400, 400], statuses)
    check('10b. nada é apagado nem alterado', [before, 'Resumo que deve ficar.'], [await history(keep.id), (await row(keep.id)).notes])
    const typed = await register({
      experiences: [
        { role: 'Pedreiro', company: 'Obra', activities: 'a'.repeat(5000), start_date: 202001, is_current: { x: 1 }, extra: { $gt: '' } },
        { role: 'Servente', company: 'Obra 2' },
      ],
    })
    const typedHistory = await history(typed.id)
    check('10c. campos com tipos inválidos viram texto limitado, sem campos extras', [true, 2, 2000, '202001', false, undefined], [
      ok(typed),
      typedHistory?.length,
      typedHistory?.[0]?.activities?.length,
      typedHistory?.[0]?.start_date,
      typedHistory?.[0]?.is_current,
      typedHistory?.[0]?.extra,
    ])
    const typedBad = await register({ experiences: [{ role: { $gt: '' }, company: ['x'], activities: 'Atividade' }] })
    check('10c2. cargo/empresa com tipo inválido: 400, sem erro interno e sem cadastro', [400, null], [
      typedBad.res.status,
      typedBad.id,
    ])
    const huge = await register({ experiences: Array.from({ length: 40 }, (_, i) => ({ role: `Cargo ${i}`, company: 'Obra' })) })
    check('10d. no máximo 20 experiências', 20, (await history(huge.id))?.length)
    const missing = await register({ email: keep.email, first_name: '', experiences: [] }, keep.token)
    check('10e. campos pessoais obrigatórios continuam exigidos', 400, missing.res.status)
    check('10f. ... e nada é apagado', [EXP_A, EXP_B], await history(keep.id))

    // ---------- 11. Validação no servidor, limites e autorização ----------
    console.log('--- Bloco 11: validação no servidor, limites e autorização ---')
    const victimBefore = [await history(keep.id), (await row(keep.id)).notes, (await row(keep.id)).current_employer]
    const anonWipe = await register({ email: keep.email, experiences: [], notes: '', no_experience: '0' })
    check('11a. sem login, e-mail existente: 409 e nada é apagado', [409, victimBefore], [
      anonWipe.res.status,
      [await history(keep.id), (await row(keep.id)).notes, (await row(keep.id)).current_employer],
    ])
    const otherWipe = await register({ email: keep.email, experiences: [], notes: '' }, none.token)
    check('11b. com a sessão de outro candidato: 409 e nada é apagado', [409, victimBefore], [
      otherWipe.res.status,
      [await history(keep.id), (await row(keep.id)).notes, (await row(keep.id)).current_employer],
    ])
    const noCompanyNew = await register({ experiences: [{ role: 'Pedreiro', company: '' }] })
    check('11c. API recusa experiência começada sem empresa (cadastro novo)', [400, null], [
      noCompanyNew.res.status,
      noCompanyNew.id,
    ])
    const badDates = await register(
      { email: keep.email, experiences: [{ ...EXP_B, start_date: '2020-05', end_date: '2019-01' }] },
      keep.token
    )
    check('11d. API recusa saída antes do início, sem alterar nada', [400, [EXP_A, EXP_B]], [
      badDates.res.status,
      await history(keep.id),
    ])
    // O bloco 9 removeu o histórico; regrava o registro antigo (sem empresa) como estava
    await db.query(
      "INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, 'Historico Profissional', ?, 0, 100)",
      [legacy.id, JSON.stringify(legacyHistory)]
    )
    const legacyKeep = await register({ email: legacy.email, experiences: legacyHistory }, legacy.token)
    check('11e. experiência antiga sem empresa, reenviada sem alteração, continua aceita', [true, 'Servente'], [
      ok(legacyKeep),
      (await history(legacy.id))?.[0]?.role,
    ])
    const longCompany = 'C'.repeat(140)
    const long = await register({ experiences: [{ role: 'Motorista', company: longCompany }] })
    check('11f. empresa longa não gera erro interno (cabe em current_employer)', [true, 128, 128], [
      ok(long),
      (await row(long.id)).current_employer?.length,
      (await history(long.id))?.[0]?.company?.length,
    ])
    const heavy = await register({
      experiences: Array.from({ length: 20 }, (_, i) => ({ role: `Cargo ${i}`, company: 'Obra', activities: '🏗️'.repeat(1000) })),
    })
    check('11g. histórico acima do limite do campo: 400 (sem erro interno)', [400, null], [heavy.res.status, heavy.id])
    // Removida a 1ª experiência, a nova 1ª sem empresa: a empresa removida não fica como empresa atual
    const shift = await register({ experiences: [EXP_A, { role: 'Servente', company: 'Obra Antiga' }] })
    await db.query(
      "UPDATE extra_field SET value = ? WHERE data_item_id = ? AND data_item_type = 100 AND field_name = 'Historico Profissional'",
      [JSON.stringify([EXP_A, { role: 'Servente', company: '', period: '2010' }]), shift.id]
    )
    await register({ email: shift.email, experiences: [{ role: 'Servente', company: '', period: '2010' }] }, shift.token)
    check('11h. empresa da experiência removida sai de "empresa atual"', [null, 'Servente'], [
      (await row(shift.id)).current_employer,
      await extra(shift.id, 'Ultimo Cargo'),
    ])
    // Cartão vazio gravado por versões antigas não conta como experiência informada no filtro
    const oldBlank = await register({ experiences: [] })
    await db.query(
      "INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, 'Historico Profissional', ?, 0, 100)",
      [oldBlank.id, JSON.stringify([{ role: '', company: '', period: '', activities: '' }])]
    )
    check('11i. filtro "não informada" inclui cartão vazio antigo', true, (await rhIds('nao-informada')).includes(oldBlank.id))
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
