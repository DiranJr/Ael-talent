/**
 * Experiência profissional e resumo opcionais no navegador: etapa 4 do cadastro /
 * candidatura, primeiro emprego, edição no portal do candidato e telas do RH.
 * Roda no Chromium (desktop) e no perfil de iPhone do playwright.config.js
 * (emulação, não aparelho físico). Requer API + build servidos em BASE_URL,
 * NODE_ENV=test e banco de testes descartável. Usa somente dados fictícios (@example.com).
 */
import { expect, test } from '@playwright/test'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const ADMIN = { username: 'admin', password: 'admin' }
const PASSWORD = 'senhaTeste123'
const TAG = Date.now()
const uid = (testInfo, kind) => `exp.${kind}.${testInfo.project.name}.${TAG}@example.com`.toLowerCase()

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

async function nextStep(page, step) {
  await page.locator('#next-step-btn').click()
  await expect(page.getByText(`Etapa ${step} de 6`)).toBeVisible({ timeout: 15_000 })
  await scrollSettled(page)
}

async function expectToast(page, text) {
  await expect(page.locator('.toast').filter({ hasText: text }).first()).toBeVisible({ timeout: 10_000 })
}

async function savedProfile(request, email) {
  const login = await request.post('/api/talent-pool/login', { headers: BYPASS, data: { email, password: PASSWORD } })
  expect(login.status()).toBe(200)
  const { token } = await login.json()
  const me = await request.get('/api/talent-pool/me', { headers: { Authorization: `Bearer ${token}` } })
  return (await me.json()).candidate
}

async function apiRegister(request, email, extra = {}) {
  const res = await request.post('/api/talent-pool/register', {
    headers: BYPASS,
    multipart: {
      first_name: 'Experiencia',
      last_name: 'Opcional',
      email,
      phone: '94999990000',
      city: 'Parauapebas',
      state: 'PA',
      interest_area: 'Operacional',
      desired_role: 'Ajudante de Obras',
      password: PASSWORD,
      consent_lgpd: 'true',
      educations: JSON.stringify([{ level: 'Ensino Médio Completo', course: '', institution: '', year: '' }]),
      ...extra,
    },
  })
  expect(res.ok(), await res.text()).toBe(true)
}

/** Área do candidato: entra com e-mail e senha, a menos que a sessão do cadastro já esteja aberta */
async function openCandidateArea(page, email) {
  await page.goto('/#/candidato')
  const logout = page.locator('#cand-logout-btn')
  const login = page.locator('#cand-login-email')
  await expect(logout.or(login)).toBeVisible({ timeout: 15_000 })
  if (await login.isVisible()) {
    await login.fill(email)
    await page.locator('#cand-login-password').fill(PASSWORD)
    await page.locator('#cand-login-btn').click()
  }
  await expect(logout).toBeVisible({ timeout: 15_000 })
}

/** Etapas 1 a 3 preenchidas; para na etapa 4 */
async function goToExperienceStep(page, email, path = '/#/talent-pool/register') {
  await page.goto(path)
  await page.locator('#tp-first-name').fill('Primeiro')
  await page.locator('#tp-last-name').fill('Emprego')
  await page.locator('#tp-email').fill(email)
  await page.locator('#tp-phone').fill('94999990000')
  await page.locator('#tp-city').fill('Parauapebas')
  await page.locator('#tp-password').fill(PASSWORD)
  await page.locator('#tp-password-confirm').fill(PASSWORD)
  await nextStep(page, 2)
  if (!(await page.locator('#tp-interest-area input:checked').count())) {
    await page.locator('#tp-interest-area .category-chip').first().click()
  }
  await page.locator('#tp-desired-role').fill('Ajudante de Obras')
  await nextStep(page, 3)
  await page.locator('.edu-level').first().selectOption('Ensino Médio Completo')
  await nextStep(page, 4)
}

/** Salva o perfil e espera a resposta da API (o aviso de um salvamento anterior pode continuar na tela) */
async function saveProfile(page) {
  const saved = page.waitForResponse((r) => r.url().includes('/api/talent-pool/register'))
  await page.locator('#save-profile-btn').click()
  expect((await saved).status()).toBe(200)
  await expect(page.locator('#tab-btn-profile')).toBeVisible()
}

async function expectNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, 'conteúdo mais largo que a tela').toBeLessThanOrEqual(0)
}

test.describe('Experiência profissional e resumo opcionais', () => {
  test.describe.configure({ timeout: 90_000 })

  test('etapa 4 toda em branco avança e o cadastro não grava experiência nem resumo', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'vazio')
    await goToExperienceStep(page, email)

    // Nenhum campo obrigatório nem indicador de obrigatoriedade na etapa 4
    for (const sel of ['#tp-notes', '.exp-role', '.exp-company']) {
      expect(await page.locator(sel).first().evaluate((el) => el.required), sel).toBe(false)
    }
    await expect(page.locator('label[for="tp-notes"]')).not.toContainText('*')
    await expect(page.locator('.exp-card .form-label').filter({ hasText: '*' })).toHaveCount(0)
    await expect(page.getByText('Não possuo experiência profissional / Busco meu primeiro emprego')).toBeVisible()
    await expect(page.locator('#tp-no-experience')).not.toBeChecked()
    await expectNoHorizontalOverflow(page)

    await nextStep(page, 5)
    await nextStep(page, 6)
    await expect(page.getByText('Experiência profissional: Não informada')).toBeVisible()
    await expect(page.getByText('Resumo profissional: Não informado')).toBeVisible()
    await expect(page.getByText(/Experiências \(\d+\)/)).toHaveCount(0)

    await page.locator('#tp-consent').check()
    const response = page.waitForResponse((r) => r.url().includes('/api/talent-pool/register'))
    await page.locator('#submit-talent-btn').click()
    expect((await response).status()).toBe(200)
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })

    const profile = await savedProfile(page.request, email)
    expect(profile.experiences).toEqual([])
    expect(profile.notes).toBe('')
    expect(profile.experience_years).toBe('')
    expect(profile.no_experience).toBe(false)
  })

  test('primeiro emprego: candidatura a uma vaga sem experiência e sem resumo', async ({ page, playwright, baseURL }, testInfo) => {
    const anon = await playwright.request.newContext({ baseURL, extraHTTPHeaders: BYPASS })
    const { token } = await (await anon.post('/api/admin/login', { data: ADMIN })).json()
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { ...BYPASS, Authorization: `Bearer ${token}` },
    })
    const { departments } = await (await api.get('/api/admin/departments')).json()
    const created = await api.post('/api/admin/jobs', {
      data: {
        title: `Ajudante primeiro emprego ${TAG}`,
        description: 'Vaga fictícia do teste de experiência opcional.',
        department_id: departments[0].company_department_id,
        city: 'Parauapebas',
        state: 'PA',
        openings: 1,
        is_public: true,
      },
    })
    expect(created.status()).toBeLessThan(300)
    const jobId = (await created.json()).joborder_id
    await anon.dispose()
    await api.dispose()

    const email = uid(testInfo, 'primeiro')
    await goToExperienceStep(page, email, `/#/jobs/${jobId}/apply`)
    await page.locator('#tp-no-experience').check()
    // Os cartões ficam ocultos e o botão de adicionar some; nada é exigido
    await expect(page.locator('#experiences-section')).toBeHidden()
    await expect(page.locator('#add-experience-btn')).toBeHidden()
    await nextStep(page, 5)
    await nextStep(page, 6)
    await expect(page.getByText('Sem experiência profissional (busco meu primeiro emprego)')).toBeVisible()
    await page.locator('#tp-consent').check()
    await page.locator('#submit-talent-btn').click()
    await expect(page.getByText('Candidatura Enviada com Sucesso!')).toBeVisible({ timeout: 20_000 })

    const profile = await savedProfile(page.request, email)
    expect(profile.no_experience).toBe(true)
    expect(profile.experiences).toEqual([])
    expect(profile.applications.map((a) => a.joborder_id)).toContain(jobId)
  })

  test('experiência começada é validada; a última pode ser removida', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'remover')
    await goToExperienceStep(page, email)

    // Começou a preencher sem informar a empresa: avisa e não avança
    await page.locator('.exp-role').first().fill('Pedreiro')
    await page.locator('#next-step-btn').click()
    await expectToast(page, 'Informe a empresa da experiência #1, ou remova-a.')
    await expect(page.getByText('Etapa 4 de 6')).toBeVisible()

    // Remove a única experiência (antes não havia botão para a última)
    await page.locator('.remove-exp-btn').first().click()
    await expect(page.locator('.exp-card')).toHaveCount(0)
    await expect(page.getByText('Nenhuma experiência adicionada.')).toBeVisible()

    // Adiciona duas, preenche só uma: o cartão vazio é ignorado
    await page.locator('#add-experience-btn').click()
    await page.locator('#add-experience-btn').click()
    await expect(page.locator('.exp-card')).toHaveCount(2)
    await page.locator('.exp-role').nth(1).fill('Servente')
    await page.locator('.exp-company').nth(1).fill('Construtora Fictícia')
    await page.locator('.exp-activities').nth(1).fill('Apoio na concretagem')
    await nextStep(page, 5)
    await nextStep(page, 6)
    await expect(page.getByText('Experiências (1):')).toBeVisible()
    await page.locator('#tp-consent').check()
    await page.locator('#submit-talent-btn').click()
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })

    const profile = await savedProfile(page.request, email)
    expect(profile.experiences).toHaveLength(1)
    expect(profile.experiences[0]).toMatchObject({
      role: 'Servente',
      company: 'Construtora Fictícia',
      activities: 'Apoio na concretagem',
    })
  })

  test('portal: atividades preservadas, remoção de todas as experiências e do resumo', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'portal')
    const experiences = [
      {
        role: 'Operador de Escavadeira',
        company: 'Mineração Fictícia',
        start_date: '2020-03',
        end_date: '',
        is_current: true,
        period: '03/2020 até o momento',
        activities: 'Operação diária e checklist',
      },
      {
        role: 'Ajudante',
        company: 'Construtora Fictícia',
        start_date: '2017-01',
        end_date: '2019-12',
        is_current: false,
        period: '01/2017 a 12/2019',
        activities: 'Apoio na obra',
      },
    ]
    await apiRegister(page.request, email, { experiences: JSON.stringify(experiences), notes: 'Resumo fictício.' })
    await openCandidateArea(page, email)
    await page.locator('#tab-btn-profile').click()
    await expect(page.locator('.prof-exp-item')).toHaveCount(2)
    await expect(page.locator('.p-exp-activities').first()).toHaveValue('Operação diária e checklist')

    // Salvar outra alteração não apaga datas nem atividades
    await page.locator('#prof-city').fill('Marabá')
    await saveProfile(page)
    let profile = await savedProfile(page.request, email)
    expect(profile.city).toBe('Marabá')
    expect(profile.experiences).toEqual(experiences)

    // Remove todas as experiências e o resumo
    await page.locator('#tab-btn-profile').click()
    await page.locator('.prof-del-exp').first().click()
    await page.locator('.prof-del-exp').first().click()
    await expect(page.locator('.prof-exp-item')).toHaveCount(0)
    await expect(page.getByText('Nenhuma experiência profissional informada.')).toBeVisible()
    await page.locator('#prof-notes').fill('')
    await saveProfile(page)
    profile = await savedProfile(page.request, email)
    expect(profile.experiences).toEqual([])
    expect(profile.notes).toBe('')
    expect(profile.current_employer).toBeFalsy()

    // Reabrir o perfil não cria cartão vazio
    await page.locator('#tab-btn-profile').click()
    await expect(page.locator('.prof-exp-item')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
  })

  test('RH: "Sem experiência profissional", "Não informada" e filtros de experiência', async ({ page }, testInfo) => {
    const declared = uid(testInfo, 'rh-declarou')
    const silent = uid(testInfo, 'rh-silencio')
    await apiRegister(page.request, declared, { experiences: '[]', no_experience: '1' })
    await apiRegister(page.request, silent, { experiences: '[]' })
    const declaredId = (await savedProfile(page.request, declared)).candidate_id
    const silentId = (await savedProfile(page.request, silent)).candidate_id

    await page.goto('/#/admin/login')
    await page.locator('#login-username').fill(ADMIN.username)
    await page.locator('#login-password').fill(ADMIN.password)
    await page.locator('#login-submit-btn').click()
    await expect(page.locator('.admin-shell')).toBeVisible({ timeout: 15_000 })
    await page.goto('/#/admin/talent-pool')

    const filter = page.locator('#tp-filter-exp')
    await expect(filter.locator('option[value="nao-informada"]')).toHaveCount(1, { timeout: 15_000 })
    const values = await filter.locator('option').evaluateAll((els) => els.map((o) => o.value))
    expect(values).toEqual(expect.arrayContaining(['Sem experiência', 'Menos de 1 ano', '1 a 3 anos', 'nao-informada']))

    const searched = page.waitForResponse((r) => r.url().includes('/api/talent-pool/candidates?') && r.url().includes('search='))
    await page.locator('#tp-search-input').fill(`${TAG}@example.com`)
    await searched
    const rowDeclared = page.locator(`#tp-tbody tr[data-id="${declaredId}"]`)
    const rowSilent = page.locator(`#tp-tbody tr[data-id="${silentId}"]`)
    await expect(rowDeclared).toContainText('Sem experiência profissional')
    await expect(rowSilent).toContainText('Não informada')
    await expect(rowSilent).not.toContainText('Sem exp')

    const byFirstJob = page.waitForResponse((r) => r.url().includes('experience=Sem+experi'))
    await filter.selectOption('Sem experiência')
    expect((await byFirstJob).status()).toBe(200)
    await expect(rowDeclared).toBeVisible()
    await expect(rowSilent).toHaveCount(0)

    const byNotInformed = page.waitForResponse((r) => r.url().includes('experience=nao-informada'))
    await filter.selectOption('nao-informada')
    expect((await byNotInformed).status()).toBe(200)
    await expect(rowSilent).toBeVisible()
    await expect(rowDeclared).toHaveCount(0)

    await rowSilent.locator('.view-detail-btn').click()
    await expect(page.locator('[data-testid="rh-experience"]')).toContainText('Não informada')
  })
})
