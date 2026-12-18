/**
 * A&L Talent — Suíte de Categorias Múltiplas × OpenCATS
 *
 * Garante que "Áreas de Interesse" e "CNH" com várias opções ("A; B", uma linha de
 * `extra_field`) não se perdem em nenhum sentido:
 *   - portal → banco: todas as opções elegíveis persistem, desmarcar funciona,
 *     nada é truncado e excessos são recusados com 400 em PT-BR;
 *   - OpenCATS → portal: cadastros antigos de valor único e valores digitados no
 *     OpenCATS ("A;B", "a ; B") continuam sendo lidos e filtrados;
 *   - portal → OpenCATS → banco (opcional, com OPENCATS_URL): salvar o candidato na
 *     tela nativa de edição do OpenCATS mantém a lista inteira.
 *
 * Requer a API rodando com NODE_ENV=test e o banco com as migrações até 007 aplicadas.
 * Configuração por variáveis de ambiente (padrões entre parênteses):
 *   DB_HOST (127.0.0.1), DB_PORT (3306), DB_USER (ael_dev), DB_PASS (ael_dev_2024),
 *   DB_NAME (cats), API_URL (http://localhost:3001)
 *   OPENCATS_URL (vazio = etapa do OpenCATS é pulada), ex.: http://127.0.0.1:8017
 * Usa apenas dados fictícios (@example.invalid) e remove tudo o que cria.
 */

import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import {
  CNH_CATEGORIES,
  CNH_NONE,
  categoryKey,
  EXTRA_FIELD_VALUE_MAX_BYTES,
  MAX_ITEM_LENGTH,
  MAX_LIST_ITEMS,
  parseCnh,
  parseList,
  serializeList,
} from './src/utils/categories.js'

const API_URL = (process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '')
const OPENCATS_URL = (process.env.OPENCATS_URL || '').replace(/\/$/, '')
const RUN_ID = Date.now()
const TAG = `CATMULTI ${RUN_ID}`
const PASSWORD = 'senhaTeste123'
const ALL_CNH = CNH_CATEGORIES.map((c) => c.value)

const DB_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'ael_dev',
  password: process.env.DB_PASS ?? 'ael_dev_2024',
  database: process.env.DB_NAME || 'cats',
  charset: 'utf8mb4',
}

async function api(path, { method = 'GET', body, token } = {}) {
  const headers = { 'x-test-bypass': 'ael-test-suite' }
  if (body) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${API_URL}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data = text
  try {
    data = JSON.parse(text)
  } catch (_) {}
  return { status: res.status, body: data }
}

// ─── Formulário HTML do OpenCATS (emula o envio feito pelo navegador) ─────────────
const decodeEntities = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

function attrs(tag) {
  const map = {}
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    map[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3])
  map._flags = tag.replace(/(["'])[\s\S]*?\1/g, '')
  return map
}
const hasFlag = (a, flag) => new RegExp(`\\b${flag}\\b`, 'i').test(a._flags)

/** Lê os campos de um <form> como o navegador os enviaria (sem cliques) */
function readForm(html, formName) {
  const start = html.indexOf(`name="${formName}"`)
  if (start < 0) return null
  const formHtml = html.slice(start, html.indexOf('</form>', start)).replace(/<script[\s\S]*?<\/script>/gi, '')
  const fields = []
  const types = {}

  for (const m of formHtml.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
    const a = attrs(m[1])
    if (a.name) {
      fields.push([a.name, decodeEntities(m[2]).replace(/^\r?\n/, '')])
      types[a.name] = 'textarea'
    }
  }
  for (const m of formHtml.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const a = attrs(m[1])
    if (!a.name) continue
    const options = [...m[2].matchAll(/<option\b([^>]*)>([^<]*)/gi)].map((o) => {
      const oa = attrs(o[1])
      return { value: oa.value ?? decodeEntities(o[2]).trim(), selected: hasFlag(oa, 'selected') }
    })
    // Seleção única: vale a ÚLTIMA opção marcada; sem marcação, a primeira
    const chosen = options.filter((o) => o.selected).pop() || options[0]
    if (chosen) fields.push([a.name, chosen.value])
    types[a.name] = 'select'
  }
  const formNoBlocks = formHtml.replace(/<(textarea|select)\b[\s\S]*?<\/\1>/gi, '')
  for (const m of formNoBlocks.matchAll(/<input\b([^>]*)>/gi)) {
    const a = attrs(m[1])
    const type = (a.type || 'text').toLowerCase()
    if (!a.name || hasFlag(a, 'disabled') || ['button', 'reset', 'image', 'file'].includes(type)) continue
    if ((type === 'checkbox' || type === 'radio') && !hasFlag(a, 'checked')) continue
    if (type === 'submit' && a.name !== 'submit') continue
    fields.push([a.name, a.value ?? (type === 'checkbox' ? 'on' : '')])
    types[a.name] = type
  }
  return { fields, types }
}

async function openCatsSession(username, password) {
  const jar = new Map()
  const send = async (path, init = {}) => {
    const res = await fetch(`${OPENCATS_URL}${path}`, {
      ...init,
      redirect: 'manual',
      headers: { ...(init.headers || {}), Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    })
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim())
    }
    return res
  }
  await send('/index.php')
  await send('/index.php?m=login&a=attemptLogin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }).toString(),
  })
  return send
}

/** Abre a edição nativa do candidato e salva; `change(fields, types, labels)` pode alterar campos */
async function saveInOpenCats(send, candidateId, change) {
  const page = await send(`/index.php?m=candidates&a=edit&candidateID=${candidateId}`)
  const html = await page.text()
  const form = readForm(html, 'editCandidateForm')
  if (!form) throw new Error(`OpenCATS não abriu a edição do candidato ${candidateId} (HTTP ${page.status}).`)

  // Rótulo de cada extraFieldN ("Area de Interesse", "CNH", ...)
  const labels = {}
  for (const m of html.matchAll(/id="extraFieldLbl(\d+)">\s*([^<:]+?)\s*:/g)) labels[m[2].trim()] = `extraField${m[1]}`

  // O navegador injeta o token CSRF por JavaScript (catsInjectCSRFToken) antes de enviar
  const csrf = html.match(/CATSCsrfToken = "([^"]*)"/)?.[1]
  if (csrf && !form.fields.some(([name]) => name === 'csrfToken')) form.fields.push(['csrfToken', csrf])

  if (change) change(form.fields, form.types, labels)
  const res = await send('/index.php?m=candidates&a=edit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form.fields).toString(),
  })
  // Sem redirecionamento, o OpenCATS respondeu com uma página de erro: guarda o texto para o relatório
  const error =
    res.status === 302
      ? ''
      : (await res.text())
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300)
  return { status: res.status, location: res.headers.get('location') || '', types: form.types, labels, error }
}

// ─── Suíte ─────────────────────────────────────────────────────────────────────────
async function run() {
  console.log('======================================================================')
  console.log(`SUÍTE DE CATEGORIAS MÚLTIPLAS × OPENCATS — A&L TALENT (${API_URL})`)
  console.log('======================================================================\n')

  const results = []
  const db = await mysql.createConnection(DB_CONFIG)
  const candidateIds = []
  const userIds = []
  const departmentIds = []

  function check(name, expected, got) {
    const ok = JSON.stringify(expected) === JSON.stringify(got)
    results.push({ test: name, esperado: expected, obtido: got, status: ok ? 'APROVADO' : 'FALHOU' })
  }
  function skip(name, reason) {
    results.push({ test: name, esperado: '-', obtido: reason, status: 'PULADO' })
  }

  const storedValue = async (candidateId, field) => {
    const [rows] = await db.query(
      'SELECT value FROM extra_field WHERE data_item_type = 100 AND data_item_id = ? AND field_name = ?',
      [candidateId, field]
    )
    return rows.length === 1 ? rows[0].value : rows.length ? `${rows.length} linhas` : null
  }
  const storedIds = async (candidateId) => {
    const [rows] = await db.query(
      `SELECT field_name, extra_field_id FROM extra_field
       WHERE data_item_type = 100 AND data_item_id = ? AND field_name IN ('Area de Interesse', 'CNH')
       ORDER BY field_name`,
      [candidateId]
    )
    return rows.map((r) => `${r.field_name}#${r.extra_field_id}`)
  }

  let n = 0
  async function register(fields, token) {
    n += 1
    const res = await api('/api/talent-pool/register', {
      method: 'POST',
      token,
      body: {
        first_name: 'Teste',
        last_name: `Categorias ${n}`,
        email: `catmulti.${n}.${RUN_ID}@example.invalid`,
        phone: '94999990000',
        password: 'SenhaTeste123!',
        consent_lgpd: true,
        ...fields,
      },
    })
    if (res.body?.candidate_id && !candidateIds.includes(res.body.candidate_id))
      candidateIds.push(res.body.candidate_id)
    return res
  }
  async function insertLegacyCandidate(label, extras) {
    const [res] = await db.query(
      `INSERT INTO candidate (first_name, last_name, email1, phone_cell, source, is_active, date_created, date_modified, entered_by)
       VALUES ('Teste', ?, ?, '94999990000', ?, 1, NOW(), NOW(), 0)`,
      [`Legado ${label}`, `catmulti.legado.${label}.${RUN_ID}@example.invalid`, TAG]
    )
    candidateIds.push(res.insertId)
    for (const [field, value] of Object.entries(extras)) {
      await db.query(
        'INSERT INTO extra_field (data_item_id, field_name, value, import_id, data_item_type) VALUES (?, ?, ?, 0, 100)',
        [res.insertId, field, value]
      )
    }
    return res.insertId
  }

  try {
    // ── Preparação: RH de teste e um departamento que só existe no portal ──────────
    const userName = `catmulti_${RUN_ID}`
    const [userRes] = await db.query(
      `INSERT INTO user (user_name, first_name, last_name, email, password, access_level, can_change_password, is_test_user, is_active)
       VALUES (?, 'Teste', 'Categorias', ?, ?, 500, 1, 1, 1)`,
      [userName, `${userName}@example.invalid`, await bcrypt.hash(PASSWORD, 10)]
    )
    userIds.push(userRes.insertId)
    const login = await api('/api/admin/login', { method: 'POST', body: { username: userName, password: PASSWORD } })
    if (!login.body?.token) throw new Error(`Login do RH de teste falhou (HTTP ${login.status}).`)
    const adminToken = login.body.token

    const departmentName = `${TAG} Depto Ação & Força`
    const [deptRes] = await db.query(
      'INSERT INTO company_department (name, company_id, date_created, created_by) VALUES (?, 2, NOW(), ?)',
      [departmentName, userRes.insertId]
    )
    departmentIds.push(deptRes.insertId)

    // ── 1. Estrutura do banco ──────────────────────────────────────────────────────
    const [[column]] = await db.query(
      `SELECT DATA_TYPE AS type, CHARACTER_OCTET_LENGTH AS bytes FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'extra_field' AND COLUMN_NAME = 'value'`
    )
    // Pior caso aceito pela API: 100 itens de 128 unidades UTF-16 (até 3 bytes cada) + separadores
    const worstBytes = MAX_LIST_ITEMS * MAX_ITEM_LENGTH * 3 + (MAX_LIST_ITEMS - 1) * 2
    check('extra_field.value comporta a maior lista aceita pela API', true, Number(column?.bytes) >= worstBytes)
    check(
      'Limite em bytes da API não passa do tamanho da coluna',
      true,
      EXTRA_FIELD_VALUE_MAX_BYTES <= Number(column?.bytes)
    )
    const [[activityColumn]] = await db.query(
      `SELECT CHARACTER_OCTET_LENGTH AS bytes FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'activity' AND COLUMN_NAME = 'notes'`
    )
    check(
      'activity.notes comporta o histórico com a lista inteira',
      true,
      Number(activityColumn?.bytes) >= worstBytes + 100
    )

    const [settings] = await db.query(
      `SELECT field_name, extra_field_type FROM extra_field_settings
       WHERE data_item_type = 100 AND field_name IN ('Area de Interesse', 'CNH') ORDER BY field_name`
    )
    check(
      'Migração 007: Área e CNH como texto no OpenCATS (não lista/rádio de opção única)',
      [
        ['Area de Interesse', 1],
        ['CNH', 1],
      ],
      settings.map((s) => [s.field_name, s.extra_field_type])
    )

    // ── 2. Todas as opções elegíveis persistem ─────────────────────────────────────
    const filters = await api('/api/filters')
    const eligible = (filters.body?.interest_areas || []).map((o) => o.value)
    check('Departamento do RH aparece entre as áreas elegíveis', true, eligible.includes(departmentName))

    const all = await register({ interest_area: serializeList(eligible), driver_license: serializeList(ALL_CNH) })
    const allId = all.body?.candidate_id
    const allToken = all.body?.token
    check('Cadastro com TODAS as áreas e CNHs · 200', 200, all.status)
    check(
      'Banco guarda todas as áreas, na íntegra',
      serializeList(eligible),
      await storedValue(allId, 'Area de Interesse')
    )
    check('Banco guarda todas as CNHs, na íntegra', serializeList(ALL_CNH), await storedValue(allId, 'CNH'))
    const me = await api('/api/talent-pool/me', { token: allToken })
    check('Portal recarrega todas as áreas', eligible, parseList(me.body?.candidate?.interest_area))
    check('Portal recarrega todas as CNHs', ALL_CNH, parseCnh(me.body?.candidate?.driver_license))

    // ── 3. Desmarcar ───────────────────────────────────────────────────────────────
    const fewer = await register(
      {
        email: `catmulti.1.${RUN_ID}@example.invalid`,
        interest_area: serializeList([eligible[0], departmentName]),
        driver_license: ALL_CNH[1],
      },
      allToken
    )
    check('Atualização desmarcando opções · 200', 200, fewer.status)
    check(
      'Áreas desmarcadas saem do banco',
      serializeList([eligible[0], departmentName]),
      await storedValue(allId, 'Area de Interesse')
    )
    check('CNHs desmarcadas saem do banco', ALL_CNH[1], await storedValue(allId, 'CNH'))
    await register({ email: `catmulti.1.${RUN_ID}@example.invalid`, driver_license: CNH_NONE }, allToken)
    check('Desmarcar todas as CNHs grava "Não possui"', CNH_NONE, await storedValue(allId, 'CNH'))
    const noArea = await register({ email: `catmulti.1.${RUN_ID}@example.invalid`, interest_area: '' }, allToken)
    check(
      'Nenhuma área · 400 em PT-BR',
      [400, true],
      [noArea.status, /área de interesse/i.test(noArea.body?.message || noArea.body?.error || '')]
    )
    check(
      'Pedido recusado não altera as áreas salvas',
      serializeList([eligible[0], departmentName]),
      await storedValue(allId, 'Area de Interesse')
    )

    // ── 4. Cadastros antigos e valores escritos pelo OpenCATS ──────────────────────
    const legacyId = await insertLegacyCandidate('unico', {
      'Area de Interesse': 'Segurança do Trabalho',
      CNH: 'Categoria AB (Carro e Moto)',
    })
    const legacy = await api(`/api/talent-pool/candidates/${legacyId}`, { token: adminToken })
    check(
      'Registro antigo de valor único carrega a área',
      ['Segurança do Trabalho'],
      parseList(legacy.body?.candidate?.interest_area)
    )
    check(
      'Registro antigo "Categoria AB" vira A + B no portal',
      [ALL_CNH[0], ALL_CNH[1]],
      parseCnh(legacy.body?.candidate?.driver_license)
    )

    const typedId = await insertLegacyCandidate('digitado', {
      'Area de Interesse': 'engenharia;Meio Ambiente ;  Financeiro',
      CNH: 'Categoria B (Carro);Categoria D (Ônibus/Vans)',
    })
    const typed = await api(`/api/talent-pool/candidates/${typedId}`, { token: adminToken })
    check(
      'Valor digitado no OpenCATS ("a;B ; C") é lido item a item',
      ['engenharia', 'Meio Ambiente', 'Financeiro'],
      parseList(typed.body?.candidate?.interest_area)
    )
    check(
      'CNH digitada no OpenCATS sem espaço após ";" é lida',
      [ALL_CNH[1], ALL_CNH[3]],
      parseCnh(typed.body?.candidate?.driver_license)
    )

    const filterIds = async (area) => {
      const res = await api(`/api/talent-pool/candidates?limit=100&search=${RUN_ID}&area=${encodeURIComponent(area)}`, {
        token: adminToken,
      })
      return (res.body?.candidates || [])
        .map((c) => c.candidate_id)
        .filter((id) => candidateIds.includes(id))
        .sort((a, b) => a - b)
    }
    check('Filtro por área acha registro antigo de valor único', [legacyId], await filterIds('Segurança do Trabalho'))
    check('Filtro por área acha valor digitado com ";" sem espaço', [typedId], await filterIds('Financeiro'))
    check('Filtro por área acha valor digitado com espaço antes do ";"', [typedId], await filterIds('Meio Ambiente'))
    check('Filtro por departamento acha o candidato do portal', [allId], await filterIds(departmentName))

    // ── 5. Limites: recusa explícita, nunca truncamento ────────────────────────────
    const tooMany = Array.from({ length: MAX_LIST_ITEMS + 1 }, (_, i) => `Área ${i}`)
    const resTooMany = await register({ interest_area: serializeList(tooMany) })
    check(
      '101 áreas · 400 em PT-BR',
      [400, true],
      [resTooMany.status, /no máximo|excede/i.test(resTooMany.body?.message || '')]
    )
    const resLongItem = await register({ interest_area: 'x'.repeat(MAX_ITEM_LENGTH + 1) })
    check(
      'Área com 129 caracteres · 400 em PT-BR',
      [400, true],
      [resLongItem.status, /no máximo|excede/i.test(resLongItem.body?.message || '')]
    )
    const resHuge = await register({ driver_license: 'A'.repeat(20000) })
    check(
      'CNH com texto gigante · 400 em PT-BR',
      [400, true],
      [resHuge.status, /excede/i.test(resHuge.body?.message || '')]
    )
    const resObject = await register({ interest_area: { $gt: '' } })
    check('Área em formato inválido (objeto) · 400', 400, resObject.status)

    // Maior lista aceita, com caracteres de 3 bytes: tem de voltar inteira
    const maxItems = Array.from({ length: MAX_LIST_ITEMS }, (_, i) => `Área ${i} `.padEnd(MAX_ITEM_LENGTH, '€'))
    const resMax = await register({ interest_area: serializeList(maxItems) })
    const maxStored = await storedValue(resMax.body?.candidate_id, 'Area de Interesse')
    check('Maior lista aceita (100 × 128, multibyte) · 200', 200, resMax.status)
    check(
      'Maior lista aceita é gravada sem truncar',
      [serializeList(maxItems).length, true],
      [maxStored?.length, maxStored === serializeList(maxItems)]
    )

    // ── 6. Edição nativa no OpenCATS (portal → OpenCATS → portal) ──────────────────
    if (!OPENCATS_URL) {
      skip('OpenCATS: salvar sem mudanças preserva a lista', 'defina OPENCATS_URL para executar')
      skip('OpenCATS: RH acrescenta área digitando "; "', 'defina OPENCATS_URL para executar')
    } else {
      const full = await register({ interest_area: serializeList(eligible), driver_license: serializeList(ALL_CNH) })
      const fullId = full.body?.candidate_id
      const send = await openCatsSession(userName, PASSWORD)
      const idsBefore = await storedIds(fullId)

      const plain = await saveInOpenCats(send, fullId)
      check(
        'OpenCATS: Área e CNH aparecem como campo de texto',
        ['text', 'text'],
        [plain.types[plain.labels['Area de Interesse']], plain.types[plain.labels.CNH]]
      )
      check(
        'OpenCATS: salvar candidato redireciona para a ficha',
        [302, true, ''],
        [plain.status, plain.location.includes('a=show'), plain.error]
      )
      check(
        'OpenCATS: salvar sem mudanças preserva todas as áreas',
        serializeList(eligible),
        await storedValue(fullId, 'Area de Interesse')
      )
      check(
        'OpenCATS: salvar sem mudanças preserva todas as CNHs',
        serializeList(ALL_CNH),
        await storedValue(fullId, 'CNH')
      )
      check('OpenCATS: linhas de extra_field não são regravadas', idsBefore, await storedIds(fullId))

      const appended = `${eligible[0]}; ${eligible[1]};Área digitada pelo RH`
      await saveInOpenCats(send, fullId, (fields, _types, labels) => {
        const field = fields.find(([name]) => name === labels['Area de Interesse'])
        if (field) field[1] = appended
      })
      check('OpenCATS: RH edita a lista digitando "; "', appended, await storedValue(fullId, 'Area de Interesse'))
      const fullMe = await api('/api/talent-pool/me', { token: full.body?.token })
      check(
        'Portal lê a lista editada no OpenCATS',
        [eligible[0], eligible[1], 'Área digitada pelo RH'],
        parseList(fullMe.body?.candidate?.interest_area)
      )
      check(
        'Portal reapresenta a área digitada no OpenCATS (nada some ao salvar de novo)',
        true,
        parseList(fullMe.body?.candidate?.interest_area).some(
          (a) => categoryKey(a) === categoryKey('Área digitada pelo RH')
        )
      )
    }
  } finally {
    // Teardown: somente os registros criados por esta execução
    const ids = (list) => (list.length ? list : [0])
    try {
      const [created] = await db.query('SELECT candidate_id FROM candidate WHERE email1 LIKE ?', [
        `catmulti.%.${RUN_ID}@example.invalid`,
      ])
      const allIds = [...new Set([...candidateIds, ...created.map((r) => r.candidate_id)])]
      for (const table of ['extra_field', 'activity', 'history', 'attachment', 'saved_list_entry']) {
        await db.query(`DELETE FROM ${table} WHERE data_item_type = 100 AND data_item_id IN (?)`, [ids(allIds)])
      }
      for (const table of ['candidate_auth', 'candidate_joborder_status_history', 'candidate_joborder', 'candidate']) {
        await db.query(`DELETE FROM ${table} WHERE candidate_id IN (?)`, [ids(allIds)])
      }
      await db.query('DELETE FROM company_department WHERE company_department_id IN (?)', [ids(departmentIds)])
      for (const table of ['user_login', 'mru', 'user']) {
        await db.query(`DELETE FROM ${table} WHERE user_id IN (?)`, [ids(userIds)])
      }
    } catch (cleanErr) {
      console.warn('Aviso de limpeza de teste:', cleanErr.message)
    }
    await db.end()
  }

  console.log('\n======================================================================')
  console.log('RESUMO — CATEGORIAS MÚLTIPLAS × OPENCATS:')
  console.log('======================================================================')
  console.table(results.map(({ test, status }) => ({ test, status })))

  const failures = results.filter((r) => r.status === 'FALHOU')
  for (const { test, esperado, obtido } of failures) {
    console.log(`FALHA: ${test}\n  esperado: ${JSON.stringify(esperado)}\n  obtido:   ${JSON.stringify(obtido)}`)
  }
  const passed = results.filter((r) => r.status === 'APROVADO').length
  const skipped = results.length - passed - failures.length
  console.log(
    `\nStatus Geral: ${failures.length ? `❌ ${failures.length} FALHA(S)` : `✅ 100% APROVADO (${passed})`}${skipped ? ` · ${skipped} pulado(s)` : ''}\n`
  )
  if (failures.length) process.exit(1)
}

run().catch((err) => {
  console.error('Erro fatal na suíte de categorias × OpenCATS:', err)
  process.exit(1)
})
