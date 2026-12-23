/**
 * Compatibilidade entre navegadores: portal público, cadastro em 6 etapas com anexos
 * escolhidos pelo seletor de arquivos real (clique no botão/rótulo), área do candidato
 * e painel do RH. Roda em qualquer projeto do playwright.config.js (Chromium, Chrome,
 * Firefox, Edge, WebKit, perfis de Android e iPhone).
 * Perfis móveis são emulação (viewport, toque, user agent), não aparelhos físicos.
 * Requer API + build servidos em BASE_URL, NODE_ENV=test e banco de testes descartável.
 * Usa somente dados fictícios (@example.com).
 */
import zlib from 'node:zlib'
import { expect, test } from '@playwright/test'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const ADMIN = { username: 'admin', password: 'admin' }
const PASSWORD = 'senhaTeste123'
const TAG = Date.now()

/** PNG válido de verdade (decodificável pelo navegador), para conferir a exibição da foto */
function makePng(size, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // profundidade de bits
  ihdr[9] = 2 // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(size).fill([r, g, b]).flat())])
  const raw = Buffer.concat(Array(size).fill(row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const PHOTO = { name: 'foto.png', mimeType: 'image/png', buffer: makePng(16, [0, 91, 58]) }
const NEW_PHOTO = { name: 'foto-nova.png', mimeType: 'image/png', buffer: makePng(24, [0, 230, 118]) }
const PDF = { name: 'curriculo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% curriculo ficticio\n%%EOF\n') }
const NEW_PDF = { name: 'curriculo-novo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% novo curriculo\n%%EOF\n') }
const DOCX = {
  name: 'curriculo.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  buffer: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml word/'), Buffer.alloc(512, 0x20)]),
}

/** Dados por projeto: cada navegador cria seus próprios cadastros e vagas */
const uid = (testInfo, slug) => `e2e.compat.${slug}.${testInfo.project.name}.${TAG}@example.com`

function collectErrors(page) {
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('favicon') && errors.push(`console: ${m.text()}`))
  // O console do navegador nem sempre diz qual recurso falhou: registra a URL
  page.on('response', (r) => r.status() >= 400 && errors.push(`http ${r.status()}: ${r.request().method()} ${r.url()}`))
  return errors
}

async function expectNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, 'conteúdo mais largo que a tela').toBeLessThanOrEqual(0)
}

/** Escolhe arquivos pelo seletor nativo, clicando no controle que o usuário clicaria */
async function chooseFiles(page, trigger, files) {
  const chooser = page.waitForEvent('filechooser')
  await trigger.click()
  await (await chooser).setFiles(files)
}

async function adminApi(playwright, baseURL) {
  const anon = await playwright.request.newContext({ baseURL, extraHTTPHeaders: BYPASS })
  const { token } = await (await anon.post('/api/admin/login', { data: ADMIN })).json()
  await anon.dispose()
  return playwright.request.newContext({ baseURL, extraHTTPHeaders: { ...BYPASS, Authorization: `Bearer ${token}` } })
}

async function createJob(api, title, extra = {}) {
  const { departments } = await (await api.get('/api/admin/departments')).json()
  const res = await api.post('/api/admin/jobs', {
    data: {
      title,
      description: 'Vaga fictícia do teste de compatibilidade entre navegadores.',
      department_id: departments[0].company_department_id,
      city: 'Parauapebas',
      state: 'PA',
      openings: 1,
      is_public: true,
      ...extra,
    },
  })
  expect(res.status(), await res.text()).toBeLessThan(300)
  return (await res.json()).joborder_id
}

/** Cadastro direto pela API (dados de apoio dos testes da área do candidato e do RH) */
async function apiRegister(request, email, { jobId, photo, resume } = {}) {
  const multipart = {
    first_name: 'Compat',
    last_name: 'Navegador',
    email,
    phone: '94999990000',
    city: 'Parauapebas',
    state: 'PA',
    password: PASSWORD,
    interest_area: 'Engenharia',
    desired_role: 'Técnico de Testes',
    notes: 'Perfil fictício de teste de compatibilidade.',
    consent_lgpd: 'true',
  }
  if (jobId) multipart.job_id = String(jobId)
  if (photo) multipart.photo = photo
  if (resume) multipart.resume = resume
  const res = await request.post('/api/talent-pool/register', { headers: BYPASS, multipart })
  expect(res.status(), await res.text()).toBe(200)
  return res.json()
}

/** Perfil salvo, conferido pela API com login do próprio candidato */
async function savedProfile(request, email) {
  const login = await request.post('/api/talent-pool/login', { headers: BYPASS, data: { email, password: PASSWORD } })
  expect(login.status()).toBe(200)
  const { token } = await login.json()
  const me = await request.get('/api/talent-pool/me', { headers: { Authorization: `Bearer ${token}` } })
  return (await me.json()).candidate
}

/** Espera a rolagem animada da página terminar (clicar durante ela acerta outro ponto da tela) */
async function scrollSettled(page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise((ok) => {
            const y = window.scrollY
            setTimeout(() => ok(window.scrollY === y), 150)
          })
      )
    )
    .toBe(true)
}

/** Avança uma etapa e espera a tela seguinte */
async function nextStep(page, step) {
  await page.locator('#next-step-btn').click()
  await expect(page.getByText(`Etapa ${step} de 6`)).toBeVisible({ timeout: 15_000 })
  await scrollSettled(page)
}

async function fillStep1(page, email) {
  await page.locator('#tp-first-name').fill('Compat')
  await page.locator('#tp-last-name').fill('Navegador')
  await page.locator('#tp-email').fill(email)
  await page.locator('#tp-phone').fill('94999990000')
  await page.locator('#tp-city').fill('Parauapebas')
  await page.locator('#tp-password').fill(PASSWORD)
  await page.locator('#tp-password-confirm').fill(PASSWORD)
}

/** Etapas 2 a 5 com o mínimo obrigatório; chega na etapa 6 */
async function fillSteps2to5(page) {
  const unchecked = page.locator('#tp-interest-area .category-chip:not(:has(input:checked))')
  if (!(await page.locator('#tp-interest-area input:checked').count())) await unchecked.first().click()
  await page.locator('#tp-desired-role').fill('Técnico de Testes')
  await nextStep(page, 3)
  await page.locator('.edu-level').first().selectOption('Superior Completo')
  await page.locator('.edu-course').first().fill('Engenharia de Testes')
  await nextStep(page, 4)
  await page.locator('#tp-notes').fill('Perfil fictício de teste de compatibilidade.')
  await page.locator('.exp-role').first().fill('Analista')
  await page.locator('.exp-company').first().fill('Empresa Fictícia')
  await nextStep(page, 5)
  await nextStep(page, 6)
}

async function candidateLogin(page, email) {
  await page.goto('/#/candidato')
  await page.locator('#cand-login-email').fill(email)
  await page.locator('#cand-login-password').fill(PASSWORD)
  await page.locator('#cand-login-btn').click()
  await expect(page.locator('#cand-logout-btn')).toBeVisible({ timeout: 15_000 })
}

/** Abre o currículo (window.open em nova aba) e confere que o arquivo foi servido */
async function expectResumeOpens(page, trigger) {
  const context = page.context()
  const served = context.waitForEvent('response', {
    predicate: (r) => /\/attachments\/\d+\/download\?dl=/.test(r.url()),
    timeout: 15_000,
  })
  const popup = context.waitForEvent('page', { timeout: 15_000 })
  await trigger.click({ timeout: 10_000 })
  const response = await served
  expect(response.status()).toBe(200)
  await (await popup).close().catch(() => {})
}

// ─── Portal público ─────────────────────────────────────────────────────────

test.describe('Compatibilidade — portal público', () => {
  let api
  let jobs = {}

  test.beforeAll(async ({ playwright, baseURL }, testInfo) => {
    api = await adminApi(playwright, baseURL)
    const name = testInfo.project.name
    jobs = {
      open: await createJob(api, `Vaga Compat Aberta ${name} ${TAG}`),
      closed: await createJob(api, `Vaga Compat Encerrada ${name} ${TAG}`, { is_public: false, status: 'Closed' }),
      draft: await createJob(api, `Vaga Compat Rascunho ${name} ${TAG}`, { is_public: false }),
    }
  })

  test.afterAll(async () => {
    for (const id of Object.values(jobs)) await api.delete(`/api/admin/jobs/${id}`)
    await api.dispose()
  })

  test('home, busca por texto e filtro de área', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    await page.goto('/#/')
    await expect(page.locator('.hero')).toBeVisible()
    await expect(page.locator('.job-card').first()).toBeVisible({ timeout: 15_000 })
    await expectNoHorizontalOverflow(page)

    // Busca: a lista mostra exatamente o que a API devolveu para o termo
    const term = `Compat Aberta ${testInfo.project.name} ${TAG}`
    const searched = page.waitForResponse((r) => r.url().includes('/api/jobs?') && r.url().includes('q='))
    await page.locator('#filter-search').fill(term)
    const searchJson = await (await searched).json()
    expect(searchJson.jobs.map((j) => j.joborder_id)).toEqual([jobs.open])
    await expect(page.locator('.job-card')).toHaveCount(1)
    await expect(page.locator('.job-card-title')).toHaveText(`Vaga ${term}`)

    // Filtro de área (seletor próprio, não <select> nativo)
    await page.locator('#filter-search').fill('')
    const { departments } = await (await page.request.get('/api/filters')).json()
    const dept = departments[0]
    const filtered = page.waitForResponse((r) => r.url().includes('/api/jobs?') && r.url().includes('department='))
    await page.locator('#filter-dept-select-btn').click()
    await page.locator('#filter-dept-select .custom-select__option', { hasText: dept.label }).click()
    const deptJson = await (await filtered).json()
    expect(deptJson.jobs.length).toBeGreaterThan(0)
    await expect(page.locator('.job-card')).toHaveCount(deptJson.jobs.length)
    await expect(page.locator('#filter-dept-select-btn')).toContainText(dept.label)
    expect(errors).toEqual([])
  })

  test('detalhe da vaga, compartilhamento e link direto', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    await page.goto('/#/')
    const card = page.locator('.job-card', { hasText: `Compat Aberta ${testInfo.project.name} ${TAG}` })
    // Espera a lista filtrada: clicar no card da lista anterior (que a busca substitui) não navega
    const searched = page.waitForResponse((r) => r.url().includes('/api/jobs?') && r.url().includes('q='))
    await page.locator('#filter-search').fill(`Compat Aberta ${testInfo.project.name} ${TAG}`)
    await searched
    await expect(page.locator('.job-card')).toHaveCount(1)
    await expect(card).toHaveCount(1)
    await card.click()
    await expect(page).toHaveURL(new RegExp(`#/jobs/${jobs.open}$`))
    await expect(page.locator('#job-detail-title')).toHaveText(`Vaga Compat Aberta ${testInfo.project.name} ${TAG}`)
    await expect(page.locator('#open-apply-btn')).toBeVisible()
    await expectNoHorizontalOverflow(page)

    await page.locator('#public-share-job-btn').click()
    await expect(page.locator('#share-modal-title')).toBeVisible()
    const shareUrl = await page.locator('#share-job-url-input').inputValue()
    expect(shareUrl).toContain(`#/jobs/${jobs.open}`)
    expect(await page.locator('#share-apply-url-input').inputValue()).toContain(`${jobs.open}`)
    expect(await page.locator('#share-whatsapp-btn').getAttribute('href')).toMatch(/^https:\/\/(api\.whatsapp\.com|wa\.me)\//)
    await expect(page.locator('#share-qr-svg-container svg')).toBeVisible()
    // Copiar: API de área de transferência ou o fallback com execCommand, conforme o navegador
    await page.locator('.share-copy-btn').first().click()
    await expect(page.locator('.toast').filter({ hasText: /copiado/i }).first()).toBeVisible()
    await page.locator('#share-modal-close-btn').click()
    await expect(page.locator('#share-modal-title')).toBeHidden()

    // O link compartilhado abre a vaga direto (nova aba, sem histórico)
    const fresh = await page.context().newPage()
    await fresh.goto(shareUrl)
    await expect(fresh.locator('#job-detail-title')).toHaveText(`Vaga Compat Aberta ${testInfo.project.name} ${TAG}`)
    await fresh.close()
    expect(errors).toEqual([])
  })

  test('vagas encerradas e não publicadas não aparecem nem aceitam candidatura', async ({ page }) => {
    const { jobs: listed } = await (await page.request.get('/api/jobs')).json()
    const ids = listed.map((j) => j.joborder_id)
    expect(ids).toContain(jobs.open)
    expect(ids).not.toContain(jobs.closed)
    expect(ids).not.toContain(jobs.draft)

    for (const id of [jobs.closed, jobs.draft]) {
      await page.goto(`/#/jobs/${id}`)
      await expect(page.getByText(/não encontrada/i).first()).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('#open-apply-btn')).toHaveCount(0)
      await page.goto(`/#/jobs/${id}/apply`)
      await page.waitForLoadState('networkidle')
      // Sem a vaga, o formulário não pode se apresentar como candidatura a ela
      await expect(page.getByText(/Rascunho|Encerrada/)).toHaveCount(0)
    }
  })
})

// ─── Cadastro e candidatura ─────────────────────────────────────────────────

test.describe('Compatibilidade — cadastro e candidatura', () => {
  test.describe.configure({ timeout: 120_000 })
  let api
  let jobId

  test.beforeAll(async ({ playwright, baseURL }, testInfo) => {
    api = await adminApi(playwright, baseURL)
    jobId = await createJob(api, `Vaga Compat Cadastro ${testInfo.project.name} ${TAG}`)
  })

  test.afterAll(async () => {
    await api.delete(`/api/admin/jobs/${jobId}`)
    await api.dispose()
  })

  test('campos obrigatórios e e-mail já cadastrado bloqueiam o avanço', async ({ page }, testInfo) => {
    const existing = uid(testInfo, 'existente')
    await apiRegister(page.request, existing)

    await page.goto('/#/talent-pool/register')
    await page.locator('#next-step-btn').click()
    await expect(page.locator('.toast').filter({ hasText: 'nome e sobrenome' })).toBeVisible()
    await expect(page.getByText('Etapa 1 de 6')).toBeVisible()

    await fillStep1(page, existing)
    await page.locator('#tp-phone').focus() // blur do e-mail dispara a checagem
    await expect(page.locator('#tp-email-feedback')).toContainText('já possui cadastro')
    await page.locator('#next-step-btn').click()
    await expect(page.locator('.toast').filter({ hasText: 'já está cadastrado' })).toBeVisible()
    await expect(page.getByText('Etapa 1 de 6')).toBeVisible()
    await expect(page.locator('#tp-email-feedback a[href="#/candidato"]')).toBeVisible()
  })

  test('sem anexos, todas as áreas, várias CNH, duas formações e duas experiências', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    const email = uid(testInfo, 'completo')
    const { interest_areas: areas } = await (await page.request.get('/api/filters')).json()

    await page.goto('/#/talent-pool/register')
    await fillStep1(page, email)
    await nextStep(page, 2)
    const chips = page.locator('#tp-interest-area .category-chip')
    await expect(chips).toHaveCount(areas.length)
    for (let i = 0; i < areas.length; i++) await chips.nth(i).click()
    await expect(page.locator('#tp-interest-area input:checked')).toHaveCount(areas.length)
    for (const cat of ['Categoria A ', 'Categoria C ', 'Categoria E ']) {
      await page.locator('#tp-cnh .category-chip', { hasText: cat }).click()
    }
    // "Não possuo CNH" é exclusivo: some ao marcar uma categoria
    await expect(page.locator('#tp-cnh input[data-exclusive]')).not.toBeChecked()
    await page.locator('#tp-desired-role').fill('Motorista Operador')
    await nextStep(page, 3)

    await page.locator('#add-education-btn').click()
    await expect(page.locator('.edu-card')).toHaveCount(2)
    await page.locator('.edu-level').nth(0).selectOption('Superior Completo')
    await page.locator('.edu-course').nth(0).fill('Engenharia Civil')
    await page.locator('.edu-institution').nth(0).fill('Universidade Fictícia')
    await page.locator('.edu-level').nth(1).selectOption('Técnico Completo')
    await page.locator('.edu-course').nth(1).fill('Técnico em Mecânica')
    await nextStep(page, 4)

    await page.locator('#tp-notes').fill('Resumo profissional fictício com duas experiências.')
    await page.locator('#add-experience-btn').click()
    await expect(page.locator('.exp-card')).toHaveCount(2)
    await page.locator('.exp-role').nth(0).fill('Operador')
    await page.locator('.exp-company').nth(0).fill('Mineradora Fictícia')
    await page.locator('.exp-start').nth(0).fill('2020-03')
    // Experiência nova já vem marcada como "emprego atual" (data de saída desabilitada)
    await expect(page.locator('.exp-current-cb').nth(0)).toBeChecked()
    await expect(page.locator('.exp-end').nth(0)).toBeDisabled()
    await page.locator('.exp-role').nth(1).fill('Motorista')
    await page.locator('.exp-company').nth(1).fill('Transportes Fictícios')
    await page.locator('.exp-start').nth(1).fill('2017-01')
    await page.locator('.exp-current-cb').nth(1).uncheck()
    await expect(page.locator('.exp-end').nth(1)).toBeEnabled()
    await page.locator('.exp-end').nth(1).fill('2019-12')
    await nextStep(page, 5)
    await page.locator('.skill-pill-btn', { hasText: 'NR-35' }).click()
    await nextStep(page, 6)
    await expect(page.getByText('Formações (2)')).toBeVisible()
    await expect(page.getByText('Experiências (2)')).toBeVisible()

    const register = page.waitForRequest((r) => r.url().includes('/api/talent-pool/register') && r.method() === 'POST')
    await page.locator('#tp-consent').check()
    await page.locator('#submit-talent-btn').click()
    const body = (await register).postDataBuffer()?.toString('latin1') || ''
    expect(body).not.toContain('name="photo"')
    expect(body).not.toContain('name="resume"')
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })
    await expectNoHorizontalOverflow(page)

    const profile = await savedProfile(page.request, email)
    expect(profile.interest_area.split('; ').sort()).toEqual(areas.map((a) => a.value).sort())
    expect(profile.driver_license).toBe('Categoria A (Moto); Categoria C (Caminhão); Categoria E (Carretas/Pesados)')
    expect(profile.educations.map((e) => e.course)).toEqual(['Engenharia Civil', 'Técnico em Mecânica'])
    expect(profile.experiences.map((e) => e.company)).toEqual(['Mineradora Fictícia', 'Transportes Fictícios'])
    expect(profile.experiences.map((e) => e.period)).toEqual(['03/2020 até o momento', '01/2017 a 12/2019'])
    expect(profile.key_skills).toContain('NR-35')
    expect(profile.photo_url).toBeNull()
    expect(profile.resume_filename).toBeNull()
    expect(profile.extra_fields['Consentimento LGPD']).toMatch(/^Autorizado em/)
    expect(errors).toEqual([])
  })

  test('ao avançar a etapa a página volta ao topo da nova etapa', async ({ page }, testInfo) => {
    await page.goto('/#/talent-pool/register')
    await fillStep1(page, uid(testInfo, 'rolagem'))
    // Usuário rolou até o fim da etapa para chegar ao botão "Avançar Etapa"
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await nextStep(page, 2)
    // Topo da nova etapa (progresso e título); em telas pequenas os campos podem ficar abaixo da dobra
    await expect(page.getByText('Etapa 2 de 6')).toBeInViewport()
    await expect(page.getByRole('heading', { name: /^2\. Interesse Profissional/ })).toBeInViewport()
    await page.locator('#tp-interest-area .category-chip').first().click()
    await page.locator('#tp-desired-role').fill('Técnico de Testes')
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await nextStep(page, 3)
    await expect(page.getByText('Etapa 3 de 6')).toBeInViewport()
    await expect(page.getByRole('heading', { name: /^3\. Formação Acadêmica/ })).toBeInViewport()
  })

  test('somente foto, escolhida pelo botão "Selecionar Foto"', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    const email = uid(testInfo, 'so-foto')
    await page.goto('/#/talent-pool/register')
    await fillStep1(page, email)
    await chooseFiles(page, page.locator('label[for="tp-photo-input"]'), PHOTO)
    await expect(page.locator('#tp-photo-preview-wrap img')).toHaveJSProperty('complete', true)
    expect(await page.locator('#tp-photo-preview-wrap img').evaluate((img) => img.naturalWidth)).toBe(16)
    await nextStep(page, 2)
    await fillSteps2to5(page)
    // A prévia da foto continua após ir e voltar entre as etapas
    for (let step = 5; step >= 1; step--) {
      await page.locator('#prev-step-btn').click()
      await expect(page.getByText(`Etapa ${step} de 6`)).toBeVisible()
      await scrollSettled(page)
    }
    await expect(page.locator('#tp-photo-preview-wrap img')).toHaveCount(1)
    await expect(page.locator('#tp-first-name')).toHaveValue('Compat')
    for (let step = 2; step <= 6; step++) await nextStep(page, step)

    await page.locator('#tp-consent').check()
    await page.locator('#submit-talent-btn').click()
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })
    const profile = await savedProfile(page.request, email)
    expect(profile.photo_url).toBeTruthy()
    expect(profile.resume_filename).toBeNull()
    const photo = await page.request.get(profile.photo_url)
    expect(photo.status()).toBe(200)
    expect(photo.headers()['content-type']).toMatch(/^image\/png/)
    expect(errors).toEqual([])
  })

  test('somente currículo, escolhido pelo seletor de arquivo da etapa 6', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    const email = uid(testInfo, 'so-curriculo')
    await page.goto('/#/talent-pool/register')
    await fillStep1(page, email)
    await nextStep(page, 2)
    await fillSteps2to5(page)
    await chooseFiles(page, page.locator('#tp-resume'), DOCX)
    expect(await page.locator('#tp-resume').evaluate((i) => i.files[0]?.name)).toBe('curriculo.docx')
    await page.locator('#tp-consent').check()
    await page.locator('#submit-talent-btn').click()
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })
    const profile = await savedProfile(page.request, email)
    expect(profile.resume_filename).toBe('curriculo.docx')
    expect(profile.photo_url).toBeNull()
    expect(errors).toEqual([])
  })

  test('candidatura à vaga com foto + currículo, LGPD obrigatória e clique duplo', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    const email = uid(testInfo, 'vaga')
    const registerCalls = []
    page.on('request', (r) => r.url().includes('/api/talent-pool/register') && registerCalls.push(r))

    await page.goto(`/#/jobs/${jobId}/apply`)
    await fillStep1(page, email)
    await chooseFiles(page, page.locator('label[for="tp-photo-input"]'), PHOTO)
    await expect(page.locator('#tp-photo-preview-wrap img')).toHaveCount(1)
    await nextStep(page, 2)
    // A área da vaga já vem marcada
    await expect(page.locator('#tp-interest-area input:checked')).not.toHaveCount(0)
    await fillSteps2to5(page)
    await chooseFiles(page, page.locator('#tp-resume'), PDF)

    // Sem o consentimento o navegador bloqueia o envio (checkbox required)
    await page.locator('#submit-talent-btn').click()
    await page.waitForTimeout(500)
    expect(registerCalls).toHaveLength(0)
    expect(await page.locator('#tp-consent').evaluate((c) => c.validity.valueMissing)).toBe(true)
    await expect(page.getByText('Etapa 6 de 6')).toBeVisible()

    await page.locator('#tp-consent').check()
    const response = page.waitForResponse((r) => r.url().includes('/api/talent-pool/register'))
    await page.locator('#submit-talent-btn').dblclick()
    expect((await response).status()).toBe(200)
    await expect(page.getByText('Candidatura Enviada com Sucesso!')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('Envie apenas um arquivo por vez')).toHaveCount(0)
    expect(registerCalls, 'o clique duplo não pode gerar dois envios').toHaveLength(1)
    // O corpo com arquivos não é exposto por todos os motores; os anexos são conferidos no perfil salvo
    expect(registerCalls[0].headers()['content-type']).toMatch(/^multipart\/form-data; boundary=/)

    const profile = await savedProfile(page.request, email)
    expect(profile.resume_filename).toBe('curriculo.pdf')
    expect(profile.photo_url).toBeTruthy()
    expect(profile.applications.map((a) => a.joborder_id)).toContain(jobId)
    await expectNoHorizontalOverflow(page)
    expect(errors).toEqual([])
  })

  test('falhas de rede e do servidor não perdem os dados nem os anexos', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'falha')
    await page.goto('/#/talent-pool/register')
    await fillStep1(page, email)
    await chooseFiles(page, page.locator('label[for="tp-photo-input"]'), PHOTO)
    await nextStep(page, 2)
    await fillSteps2to5(page)
    await chooseFiles(page, page.locator('#tp-resume'), PDF)
    await page.locator('#tp-consent').check()

    const failures = ['abort', 500]
    await page.route('**/api/talent-pool/register', async (route) => {
      const next = failures.shift()
      if (next === 'abort') return route.abort('connectionreset')
      if (next === 500) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"falha simulada"}' })
      return route.continue()
    })

    for (const expected of [/conexão oscilou|sem conexão/i, /Não foi possível concluir sua inscrição/]) {
      await page.locator('#submit-talent-btn').click()
      await expect(page.locator('.toast-error').filter({ hasText: expected })).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.toast-error').filter({ hasText: 'Seus dados continuam preenchidos' }).first()).toBeVisible()
      // Mesma etapa, consentimento e arquivo mantidos, botão liberado para tentar de novo
      await expect(page.getByText('Etapa 6 de 6')).toBeVisible()
      await expect(page.locator('#tp-consent')).toBeChecked()
      expect(await page.locator('#tp-resume').evaluate((i) => i.files[0]?.name)).toBe('curriculo.pdf')
      await expect(page.locator('#submit-talent-btn')).toBeEnabled()
    }

    await page.locator('#submit-talent-btn').click()
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })
    const profile = await savedProfile(page.request, email)
    expect(profile.first_name).toBe('Compat')
    expect(profile.photo_url).toBeTruthy()
    expect(profile.resume_filename).toBe('curriculo.pdf')
  })
})

// ─── Área do candidato ──────────────────────────────────────────────────────

test.describe('Compatibilidade — área do candidato', () => {
  test.describe.configure({ timeout: 90_000 })
  let api
  let jobId
  let jobTitle

  test.beforeAll(async ({ playwright, baseURL }, testInfo) => {
    api = await adminApi(playwright, baseURL)
    jobTitle = `Vaga Compat Portal ${testInfo.project.name} ${TAG}`
    jobId = await createJob(api, jobTitle)
  })

  test.afterAll(async () => {
    await api.delete(`/api/admin/jobs/${jobId}`)
    await api.dispose()
  })

  test('login, candidaturas, perfil, troca de foto e currículo, logout', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    const email = uid(testInfo, 'portal')
    await apiRegister(page.request, email, { jobId, photo: PHOTO, resume: PDF })

    await candidateLogin(page, email)
    await expect(page.locator('#tab-btn-apps')).toContainText('(1)')
    await expect(page.getByText(jobTitle).first()).toBeVisible()
    await expect(page.locator('#portal-avatar-img')).toBeVisible()
    expect(await page.locator('#portal-avatar-img').evaluate((img) => img.naturalWidth)).toBe(16)
    await expectNoHorizontalOverflow(page)

    // Atualizar perfil
    await page.locator('#tab-btn-profile').click()
    await page.locator('#prof-desired-role').fill('Coordenador de Testes')
    await page.locator('#prof-city').fill('Marabá')
    await page.locator('#save-profile-btn').click()
    await expect(page.locator('.toast').filter({ hasText: 'Perfil Atualizado' })).toBeVisible({ timeout: 15_000 })
    let profile = await savedProfile(page.request, email)
    expect(profile.desired_role).toBe('Coordenador de Testes')
    expect(profile.city).toBe('Marabá')
    expect(profile.applications.map((a) => a.joborder_id)).toContain(jobId)

    // Trocar foto (POST /api/talent-pool/photo)
    await page.locator('#tab-btn-profile').click()
    const photoSaved = page.waitForResponse((r) => r.url().endsWith('/api/talent-pool/photo'))
    await chooseFiles(page, page.locator('label[for="edit-photo-file"]'), NEW_PHOTO)
    expect((await photoSaved).status()).toBe(200)
    await expect(page.locator('.toast').filter({ hasText: 'Foto Atualizada' })).toBeVisible()
    await expect.poll(() => page.locator('#portal-avatar-img').evaluate((img) => img.naturalWidth)).toBe(24)

    // Trocar currículo (POST /api/talent-pool/resume)
    await page.locator('#tab-btn-profile').click()
    const resumeSaved = page.waitForResponse((r) => r.url().endsWith('/api/talent-pool/resume'))
    await chooseFiles(page, page.locator('label[for="edit-resume-file"]'), NEW_PDF)
    expect((await resumeSaved).status()).toBe(200)
    await expect(page.locator('.toast').filter({ hasText: 'Currículo Atualizado' })).toBeVisible()
    await page.locator('#tab-btn-profile').click()
    await expect(page.locator('#edit-resume-current')).toContainText('curriculo-novo.pdf')
    profile = await savedProfile(page.request, email)
    expect(profile.resume_filename).toBe('curriculo-novo.pdf')

    // Sair
    await page.locator('#cand-logout-btn').click()
    await expect(page.locator('#cand-login-email')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('ael_candidate_token'))).toBeNull()
    await page.reload()
    await expect(page.locator('#cand-login-email')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('nome do currículo atual aparece e abre o arquivo pela Minha Área', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'meu-curriculo')
    await apiRegister(page.request, email, { resume: PDF })
    await candidateLogin(page, email)
    await page.locator('#tab-btn-profile').click()
    const link = page.locator('#edit-resume-current .js-open-resume')
    await expect(link).toHaveText('curriculo.pdf')
    // O link precisa estar realmente na tela (não escondido pelas reticências do texto cortado)
    await link.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const visible = await link.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const clip = el.parentElement.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + Math.min(box.width / 2, 10), box.top + box.height / 2)
      return { insideContainer: box.right <= clip.right + 1, hitIsLink: hit === el }
    })
    expect(visible, 'link do currículo coberto pelas reticências do contêiner').toEqual({ insideContainer: true, hitIsLink: true })
    await expectResumeOpens(page, link)
  })
})

// ─── Painel do RH ───────────────────────────────────────────────────────────

test.describe('Compatibilidade — painel do RH', () => {
  test.describe.configure({ timeout: 90_000 })

  test('login, dashboard, vagas, banco de talentos, foto e currículo', async ({ page }, testInfo) => {
    const errors = collectErrors(page)
    const email = uid(testInfo, 'rh')
    const { candidate_id: candidateId } = await apiRegister(page.request, email, { photo: PHOTO, resume: PDF })

    await page.goto('/#/admin/login')
    await page.locator('#login-username').fill(ADMIN.username)
    await page.locator('#login-password').fill(ADMIN.password)
    await page.locator('#login-submit-btn').click()
    await expect(page.locator('.admin-shell')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.metrics-grid')).toBeVisible()

    await page.goto('/#/admin/jobs')
    await expect(page.locator('.data-table tbody tr').first()).toBeVisible({ timeout: 15_000 })

    await page.goto('/#/admin/talent-pool')
    const searched = page.waitForResponse((r) => r.url().includes('/api/talent-pool/candidates?') && r.url().includes('search='))
    await page.locator('#tp-search-input').fill(email)
    await searched
    const row = page.locator(`#tp-tbody tr[data-id="${candidateId}"]`)
    await expect(row).toBeVisible()
    await expect(page.locator('#tp-tbody tr')).toHaveCount(1)
    // Foto exibida de verdade (link assinado carregado e decodificado pelo navegador)
    await expect.poll(() => row.locator('img').evaluate((img) => img.naturalWidth)).toBe(16)
    await expectResumeOpens(page, row.locator('.js-open-attachment'))

    await row.locator('.view-detail-btn').click()
    await expect(page.locator('#modal-cand-title')).toHaveText('Compat Navegador')
    await expect.poll(() => page.locator('#modal-cand-body img').first().evaluate((img) => img.naturalWidth)).toBe(16)
    await expectResumeOpens(page, page.locator('#modal-cand-body .js-open-attachment'))

    // A listagem inicial mostra também cadastros de outras suítes do banco de testes compartilhado,
    // algumas com o arquivo da foto removido do disco de propósito (404 esperado nessas fotos).
    // Só valem os erros que não são foto de outro candidato.
    const { photo_attachment_id: ownPhoto } = await savedProfile(page.request, email)
    const otherPhoto404 = (e) => {
      const m = e.match(/^(?:http 404: GET .*\/api\/attachments\/(\d+)\/download\?p=)/)
      return m && Number(m[1]) !== Number(ownPhoto)
    }
    const relevant = errors.filter((e, i) => {
      if (otherPhoto404(e)) return false
      // Linha de console que acompanha um 404 de foto de outro candidato (o Chromium não diz a URL)
      return !(e.includes('status of 404') && errors.slice(0, i).some(otherPhoto404))
    })
    expect(relevant).toEqual([])
  })
})
