/**
 * Níveis de escolaridade no navegador: cadastro/candidatura (etapa 3), edição do
 * perfil e filtro do painel do RH. Roda no Chromium (desktop) e no perfil de
 * iPhone do playwright.config.js (emulação, não aparelho físico).
 * Requer API + build servidos em BASE_URL, NODE_ENV=test e banco de testes descartável.
 * Usa somente dados fictícios (@example.com).
 */
import { expect, test } from '@playwright/test'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const ADMIN = { username: 'admin', password: 'admin' }
const PASSWORD = 'senhaTeste123'
const TAG = Date.now()
const uid = (testInfo, kind) => `edu.${kind}.${testInfo.project.name}.${TAG}@example.com`.toLowerCase()

const BASIC_LEVELS = [
  'Ensino Fundamental Incompleto',
  'Ensino Fundamental Completo',
  'Ensino Médio Incompleto',
  'Ensino Médio Completo',
]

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

async function goToEducationStep(page, email) {
  await page.goto('/#/talent-pool/register')
  await page.locator('#tp-first-name').fill('Escolaridade')
  await page.locator('#tp-last-name').fill('Basica')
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
}

test.describe('Níveis de escolaridade', () => {
  test.describe.configure({ timeout: 90_000 })

  test('cadastro com Ensino Fundamental Incompleto, sem curso e sem data; edição no perfil', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'fund')
    await goToEducationStep(page, email)

    const level = page.locator('.edu-level').first()
    // Nada pré-selecionado: nem "Superior Completo" nem outro nível
    await expect(level).toHaveValue('')
    const options = await level.locator('option').evaluateAll((els) => els.map((o) => o.value))
    expect(options.slice(1, 5)).toEqual(BASIC_LEVELS)
    for (const v of ['Técnico Completo', 'Superior Completo', 'Pós-Graduação / MBA', 'Mestrado / Doutorado']) {
      expect(options).toContain(v)
    }

    // Sem nível escolhido não avança
    await page.locator('#next-step-btn').click()
    await expectToast(page, 'Selecione o nível de escolaridade.')
    await expect(page.getByText('Etapa 3 de 6')).toBeVisible()

    // Superior exige curso
    await level.selectOption('Superior Completo')
    await expect(page.locator('.edu-course-label').first()).toHaveText('Curso / Área de Formação *')
    await page.locator('#next-step-btn').click()
    await expectToast(page, 'Informe o curso ou área de formação.')
    await expect(page.getByText('Etapa 3 de 6')).toBeVisible()

    // Fundamental Incompleto: curso e data de conclusão opcionais
    await level.selectOption('Ensino Fundamental Incompleto')
    await expect(page.locator('.edu-course-label').first()).toHaveText('Curso / Área de Formação (opcional)')
    await nextStep(page, 4)
    await page.locator('#tp-notes').fill('Perfil fictício do teste de escolaridade.')
    await page.locator('.exp-role').first().fill('Ajudante')
    await page.locator('.exp-company').first().fill('Construtora Fictícia')
    await nextStep(page, 5)
    await nextStep(page, 6)
    await expect(page.getByText('Ensino Fundamental Incompleto')).toBeVisible()
    await page.locator('#tp-consent').check()
    await page.locator('#submit-talent-btn').click()
    await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible({ timeout: 20_000 })

    let profile = await savedProfile(page.request, email)
    expect(profile.educations[0]).toMatchObject({ level: 'Ensino Fundamental Incompleto', course: '', year: '', status: 'Incompleto' })
    expect(profile.extra_fields.Escolaridade).toBe('Ensino Fundamental Incompleto')

    // Edição do perfil: o nível salvo aparece selecionado e a troca é persistida
    await openCandidateArea(page, email)
    await page.locator('#tab-btn-profile').click()
    const profLevel = page.locator('.p-edu-level').first()
    await expect(profLevel).toHaveValue('Ensino Fundamental Incompleto')
    await profLevel.selectOption('Ensino Médio Incompleto')
    await page.locator('#save-profile-btn').click()
    await expect(page.locator('.toast').filter({ hasText: 'Perfil Atualizado' })).toBeVisible({ timeout: 15_000 })
    profile = await savedProfile(page.request, email)
    expect(profile.educations[0]).toMatchObject({ level: 'Ensino Médio Incompleto', status: 'Incompleto' })

    await page.locator('#tab-btn-profile').click()
    await expect(page.locator('.p-edu-level').first()).toHaveValue('Ensino Médio Incompleto')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, 'conteúdo mais largo que a tela').toBeLessThanOrEqual(0)
  })

  test('perfil sem escolaridade informada continua salvando outras alterações', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'semedu')
    const res = await page.request.post('/api/talent-pool/register', {
      headers: BYPASS,
      multipart: {
        first_name: 'Sem',
        last_name: 'Formacao',
        email,
        phone: '94999990000',
        city: 'Parauapebas',
        state: 'PA',
        interest_area: 'Operacional',
        desired_role: 'Ajudante',
        password: PASSWORD,
        consent_lgpd: 'true',
      },
    })
    expect(res.ok()).toBe(true)
    await openCandidateArea(page, email)
    await page.locator('#tab-btn-profile').click()
    await expect(page.locator('.p-edu-level').first()).toHaveValue('')
    await page.locator('#prof-city').fill('Marabá')
    await page.locator('#save-profile-btn').click()
    await expect(page.locator('.toast').filter({ hasText: 'Perfil Atualizado' })).toBeVisible({ timeout: 15_000 })
    const profile = await savedProfile(page.request, email)
    expect(profile.city).toBe('Marabá')
    expect(profile.educations[0].level).toBe('')
  })

  test('perfil antigo com Superior Completo sem curso salva sem inventar curso; trocar o nível cobra o curso', async ({
    page,
  }, testInfo) => {
    const email = uid(testInfo, 'legado')
    const res = await page.request.post('/api/talent-pool/register', {
      headers: BYPASS,
      multipart: {
        first_name: 'Perfil',
        last_name: 'Antigo',
        email,
        phone: '94999990000',
        city: 'Parauapebas',
        state: 'PA',
        interest_area: 'Operacional',
        desired_role: 'Ajudante',
        password: PASSWORD,
        consent_lgpd: 'true',
        // Formato gravado pela versão anterior quando o candidato não escolhia o nível
        educations: JSON.stringify([{ level: 'Superior Completo', course: '', institution: '', year: '', status: 'Concluído' }]),
      },
    })
    expect(res.ok()).toBe(true)
    await openCandidateArea(page, email)
    await page.locator('#tab-btn-profile').click()
    const profLevel = page.locator('.p-edu-level').first()
    await expect(profLevel).toHaveValue('Superior Completo')

    // Trocar para outro nível que exige curso, sem informar o curso: bloqueia com aviso
    await profLevel.selectOption('Técnico Completo')
    await page.locator('#save-profile-btn').click()
    await expectToast(page, 'Informe o curso ou área de formação.')

    // Voltar ao nível gravado e mudar só a cidade: salva, sem alterar a escolaridade
    await profLevel.selectOption('Superior Completo')
    await page.locator('#prof-city').fill('Canaã dos Carajás')
    await page.locator('#save-profile-btn').click()
    await expect(page.locator('.toast').filter({ hasText: 'Perfil Atualizado' })).toBeVisible({ timeout: 15_000 })
    const profile = await savedProfile(page.request, email)
    expect(profile.city).toBe('Canaã dos Carajás')
    expect(profile.educations[0]).toMatchObject({ level: 'Superior Completo', course: '' })
  })

  test('RH vê e filtra a escolaridade básica', async ({ page }, testInfo) => {
    const email = uid(testInfo, 'rh')
    const res = await page.request.post('/api/talent-pool/register', {
      headers: BYPASS,
      multipart: {
        first_name: 'Filtro',
        last_name: 'Escolaridade',
        email,
        phone: '94999990000',
        city: 'Parauapebas',
        state: 'PA',
        interest_area: 'Operacional',
        desired_role: 'Ajudante',
        password: PASSWORD,
        consent_lgpd: 'true',
        educations: JSON.stringify([{ level: 'Ensino Fundamental Completo', course: '', institution: '', year: '' }]),
      },
    })
    expect(res.ok()).toBe(true)
    const { candidate_id: candidateId } = await savedProfile(page.request, email)

    await page.goto('/#/admin/login')
    await page.locator('#login-username').fill(ADMIN.username)
    await page.locator('#login-password').fill(ADMIN.password)
    await page.locator('#login-submit-btn').click()
    await expect(page.locator('.admin-shell')).toBeVisible({ timeout: 15_000 })
    await page.goto('/#/admin/talent-pool')

    const filter = page.locator('#tp-filter-edu')
    await expect(filter.locator('option[value="grupo:fundamental"]')).toHaveCount(1, { timeout: 15_000 })
    const filterValues = await filter.locator('option').evaluateAll((els) => els.map((o) => o.value))
    expect(filterValues).toEqual(expect.arrayContaining(['grupo:fundamental', 'grupo:medio', ...BASIC_LEVELS]))

    const searched = page.waitForResponse((r) => r.url().includes('/api/talent-pool/candidates?') && r.url().includes('search='))
    await page.locator('#tp-search-input').fill(email)
    await searched
    const row = page.locator(`#tp-tbody tr[data-id="${candidateId}"]`)
    await expect(row).toBeVisible()
    await expect(row).toContainText('Ensino Fundamental Completo')

    const byGroup = page.waitForResponse((r) => r.url().includes('education=grupo%3Afundamental'))
    await filter.selectOption('grupo:fundamental')
    expect((await byGroup).status()).toBe(200)
    await expect(row).toBeVisible()

    const byOther = page.waitForResponse((r) => r.url().includes('education=Ensino+Fundamental+Incompleto'))
    await filter.selectOption('Ensino Fundamental Incompleto')
    expect((await byOther).status()).toBe(200)
    await expect(row).toHaveCount(0)

    const byLevel = page.waitForResponse((r) => r.url().includes('education=Ensino+Fundamental+Completo'))
    await filter.selectOption('Ensino Fundamental Completo')
    expect((await byLevel).status()).toBe(200)
    await expect(row).toBeVisible()

    await row.locator('.view-detail-btn').click()
    await expect(page.locator('#modal-cand-body')).toContainText('Ensino Fundamental Completo')
  })
})
