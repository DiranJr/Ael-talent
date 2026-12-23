/**
 * Seleção múltipla de categorias (candidato) e edição de vagas publicadas (RH).
 * Requer API + build servidos em BASE_URL, NODE_ENV=test e banco de testes descartável.
 */
import { expect, test } from '@playwright/test'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const TAG = Date.now()
const PASSWORD = 'senhaTeste123'

function collectErrors(page) {
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`))
  return errors
}

const checkedValues = (page, id) =>
  page.locator(`#${id} input:checked`).evaluateAll((inputs) => inputs.map((i) => i.value).sort())

async function candidateLogin(page, email) {
  await page.locator('#cand-login-email').fill(email)
  await page.locator('#cand-login-password').fill(PASSWORD)
  await page.locator('#cand-login-btn').click()
  await page.locator('#tab-btn-profile').click()
}

for (const [device, viewport] of Object.entries({
  desktop: { width: 1280, height: 720 },
  mobile: { width: 360, height: 740 },
})) {
  test.describe(`Categorias do candidato (${device})`, () => {
    test.use({ viewport, hasTouch: device === 'mobile' })

    test('cadastro com todas as áreas, desmarcar, salvar, recarregar e novo login', async ({ page }) => {
      test.setTimeout(90_000) // percorre cadastro, portal, reload e novo login; leva ~15s em máquina livre
      const errors = collectErrors(page)
      const email = `e2e.categorias.${device}.${TAG}@example.com`
      const { interest_areas: areas } = await (await page.request.get('/api/filters')).json()
      expect(areas.length).toBeGreaterThanOrEqual(10)

      await page.goto('/#/talent-pool/register')
      await page.locator('#tp-first-name').fill('Carla')
      await page.locator('#tp-last-name').fill('Categorias')
      await page.locator('#tp-email').fill(email)
      await page.locator('#tp-phone').fill('94999990000')
      await page.locator('#tp-city').fill('Parauapebas')
      await page.locator('#tp-password').fill(PASSWORD)
      await page.locator('#tp-password-confirm').fill(PASSWORD)
      await page.locator('#next-step-btn').click()

      // Todas as áreas elegíveis estão disponíveis e podem ser marcadas juntas
      const areaChips = page.locator('#tp-interest-area .category-chip')
      await expect(areaChips).toHaveCount(areas.length)
      for (let i = 0; i < areas.length; i++) await areaChips.nth(i).click()
      expect(await checkedValues(page, 'tp-interest-area')).toEqual(areas.map((a) => a.value).sort())
      await page.locator('#tp-cnh .category-chip', { hasText: 'Categoria A ' }).click()
      await page.locator('#tp-cnh .category-chip', { hasText: 'Categoria D ' }).click()
      await page.locator('#tp-desired-role').fill('Motorista')
      await page.locator('#next-step-btn').click()
      await page.locator('.edu-level').first().selectOption('Técnico Completo')
      await page.locator('.edu-course').first().fill('Logística')
      await page.locator('#next-step-btn').click()
      await page.locator('#tp-notes').fill('Perfil fictício de teste automatizado.')
      await page.locator('.exp-role').first().fill('Motorista')
      await page.locator('.exp-company').first().fill('Empresa Fictícia')
      await page.locator('#next-step-btn').click()
      await page.locator('#next-step-btn').click()
      await page.locator('#tp-consent').check()
      await page.locator('#submit-talent-btn').click()
      await page.locator('a[href="#/candidato"].btn-primary').click()

      // Portal: mesmas escolhas; desmarca duas áreas e uma CNH
      await page.locator('#tab-btn-profile').click()
      expect(await checkedValues(page, 'prof-area')).toEqual(areas.map((a) => a.value).sort())
      for (const name of ['Financeiro', 'Outra']) {
        await page.locator('#prof-area .category-chip', { hasText: name }).click()
      }
      await page.locator('#prof-cnh .category-chip', { hasText: 'Categoria D ' }).click()
      await page.screenshot({ path: `test-results/categorias-${device}.png`, fullPage: true })
      await page.locator('#save-profile-btn').click()
      await expect(page.locator('.toast', { hasText: 'Perfil Atualizado' })).toBeVisible()

      const expected = areas
        .map((a) => a.value)
        .filter((a) => a !== 'Financeiro' && a !== 'Outra')
        .sort()
      const expectSaved = async () => {
        expect(await checkedValues(page, 'prof-area')).toEqual(expected)
        expect(await checkedValues(page, 'prof-cnh')).toEqual(['Categoria A (Moto)'])
      }
      await page.reload()
      await page.locator('#tab-btn-profile').click()
      await expectSaved()

      await page.locator('#cand-logout-btn').click()
      await candidateLogin(page, email)
      await expectSaved()

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      expect(errors).toEqual([])
    })
  })
}

test('categorias gigantes são recusadas sem travar a API', async ({ request }) => {
  const campos = { first_name: 'A', last_name: 'B', phone: '94999990002', email: `e2e.grande.${TAG}@example.com`, consent_lgpd: 'true' }
  const send = (interest_area) =>
    request.post('/api/talent-pool/register', { headers: BYPASS, multipart: { ...campos, interest_area } })
  for (const size of [20_000, 900_000]) {
    const started = Date.now()
    const res = await send('a;'.repeat(size / 2))
    expect(res.status()).toBe(400)
    expect((await res.json()).error).toContain('excede o tamanho permitido')
    expect(Date.now() - started).toBeLessThan(2000)
  }
})

test.describe('Edição de vaga publicada (RH)', () => {
  let api
  let jobId
  let candidateToken

  test.beforeAll(async ({ playwright, baseURL }) => {
    const anon = await playwright.request.newContext({ baseURL, extraHTTPHeaders: BYPASS })
    const { token } = await (await anon.post('/api/admin/login', { data: { username: 'admin', password: 'admin' } })).json()
    api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { ...BYPASS, Authorization: `Bearer ${token}` },
    })
    const { departments } = await (await api.get('/api/admin/departments')).json()
    const job = await api.post('/api/admin/jobs', {
      data: {
        title: `Vaga E2E ${TAG}`,
        description: 'Descrição original',
        notes: 'NOTA INTERNA SIGILOSA',
        department_id: departments[0].company_department_id,
        city: 'Parauapebas',
        state: 'PA',
        openings: 2,
        is_public: true,
      },
    })
    jobId = (await job.json()).joborder_id
    const applied = await anon.post('/api/talent-pool/register', {
      multipart: {
        first_name: 'Caio',
        last_name: 'Candidato',
        email: `e2e.vaga.${TAG}@example.com`,
        phone: '94999990001',
        password: PASSWORD,
        interest_area: 'Engenharia',
        consent_lgpd: 'true',
        job_id: String(jobId),
      },
    })
    candidateToken = (await applied.json()).token
    await anon.dispose()
  })

  test.afterAll(async () => {
    await api.delete(`/api/admin/jobs/${jobId}`)
    await api.dispose()
  })

  test('descrição com HTML mantém a formatação e não executa scripts', async ({ page }) => {
    const description =
      '<p>Atividades: <b class="x" onclick="window.__xss=1">soldar</b></p><ul><li>NR-35</li></ul>' +
      '<img src=x onerror="window.__xss=1"><svg onload="window.__xss=1"></svg><script>window.__xss=1</script>' +
      '<a href="javascript:window.__xss=1">link</a><iframe srcdoc="<script>parent.__xss=1</script>"></iframe>'
    expect((await api.put(`/api/admin/jobs/${jobId}`, { data: { title: `Vaga E2E ${TAG}`, description } })).status()).toBe(200)
    await page.goto(`/#/jobs/${jobId}`)
    await expect(page.locator('#main-content p b', { hasText: 'soldar' })).toBeVisible()
    await expect(page.locator('#main-content li', { hasText: 'NR-35' })).toBeVisible()
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => window.__xss)).toBeUndefined()
    await expect(page.locator('#main-content').locator('[onclick],[onerror],iframe,a[href^="javascript"]')).toHaveCount(0)
  })

  test('candidato não recebe as observações internas do RH', async ({ request }) => {
    const { candidates } = await (await api.get(`/api/admin/candidates?joborder_id=${jobId}`)).json()
    const moved = await api.patch(`/api/admin/candidates/${candidates[0].candidate_id}/jobs/${jobId}/status`, {
      data: { status: 200, note: "OBSERVACAO INTERNA DO RH" },
    })
    expect(moved.status()).toBe(200)
    const me = await request.get('/api/talent-pool/me', { headers: { Authorization: `Bearer ${candidateToken}` } })
    expect(me.status()).toBe(200)
    expect(await me.text()).not.toContain('OBSERVACAO INTERNA')
    const detail = await api.get(`/api/admin/candidates/${candidates[0].candidate_id}`)
    expect(await detail.text()).toContain('OBSERVACAO INTERNA')
  })

  for (const width of [1280, 375]) {
    test(`altera todos os campos sem perder ID, status ou candidaturas (${width}px)`, async ({ page }) => {
      const errors = collectErrors(page)
      await page.setViewportSize({ width, height: 740 })
      await page.goto('/#/admin/login')
      await page.locator('#login-username').fill('admin')
      await page.locator('#login-password').fill('admin')
      await page.locator('#login-submit-btn').click()
      await expect(page.locator('.metrics-grid')).toBeVisible()
      const before = (await (await api.get('/api/admin/jobs')).json()).total

      await page.goto('/#/admin/jobs')
      await page.locator(`tr[data-id="${jobId}"] .job-edit-btn`).click()
      const title = page.locator('#job-title')
      await expect(title).toHaveValue(/^Vaga E2E/)
      await expect(page.locator('#job-department')).not.toHaveValue('')
      await expect(page.locator('#job-notes')).toHaveValue(/NOTA INTERNA/)

      const newTitle = `Vaga E2E ${TAG} editada ${width}`
      await title.fill(newTitle)
      await page.locator('#job-department').selectOption({ index: 2 })
      await page.locator('#job-type').selectOption('Temporário')
      await page.locator('#job-city').fill('Canaã dos Carajás')
      await page.locator('#job-state').fill('MG')
      await page.locator('#job-openings').fill('7')
      await page.locator('#job-desc').fill(`Nova descrição ${width}\nRequisitos: CNH D`)
      await page.screenshot({ path: `test-results/edicao-vaga-${width}.png`, fullPage: true })
      await page.locator('#job-submit-btn').click()
      await expect(page.locator('#admin-jobs-tbody')).toContainText(newTitle)

      const saved = (await (await api.get(`/api/admin/jobs/${jobId}`)).json()).job
      expect(saved).toMatchObject({
        joborder_id: jobId,
        title: newTitle,
        type: 'Temporário',
        city: 'Canaã dos Carajás',
        state: 'MG',
        openings: 7,
        status: 'Active-Share',
        public: 1,
      })
      expect((await (await api.get('/api/admin/jobs')).json()).total).toBe(before)

      const { candidates } = await (await api.get(`/api/admin/candidates?joborder_id=${jobId}`)).json()
      expect(candidates).toHaveLength(1)
      const me = await page.request.get('/api/talent-pool/me', {
        headers: { Authorization: `Bearer ${candidateToken}` },
      })
      expect((await me.json()).candidate.applications[0].job_title).toBe(newTitle)

      // Portal público reflete a edição e não expõe as observações internas
      await page.goto(`/#/jobs/${jobId}`)
      await expect(page.locator('h1')).toContainText(newTitle)
      await expect(page.locator('#app')).toContainText(`Nova descrição ${width}`)
      expect(await (await page.request.get(`/api/jobs/${jobId}`)).text()).not.toContain('NOTA INTERNA')
      expect(errors).toEqual([])
    })
  }
})
