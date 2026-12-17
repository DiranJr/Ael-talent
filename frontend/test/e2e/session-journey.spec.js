/**
 * Sessão do RH: logout seguido de novo login nunca pode resultar em tela branca.
 * Requer API + build servidos em BASE_URL, NODE_ENV=test e banco de testes descartável.
 */
import { expect, test } from '@playwright/test'

const BYPASS = { 'x-test-bypass': 'ael-test-suite' }
const ADMIN = { username: 'admin', password: 'admin' }
const RECRUITER = { username: `e2e.sessao.${Date.now()}`, password: 'senhaTeste123' }
let recruiterId
let adminHeaders

const VIEWPORTS = {
  desktop: { width: 1280, height: 720 },
  mobile: { width: 375, height: 740 },
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: BYPASS })
  const login = await (await api.post('/api/admin/login', { data: ADMIN })).json()
  adminHeaders = { ...BYPASS, Authorization: `Bearer ${login.token}` }
  const created = await api.post('/api/admin/users', {
    headers: adminHeaders,
    data: {
      user_name: RECRUITER.username,
      first_name: 'Renata',
      last_name: 'Sessão',
      password: RECRUITER.password,
      access_level: 200,
    },
  })
  recruiterId = (await created.json()).user_id
  await api.dispose()
})

test.afterAll(async ({ playwright, baseURL }) => {
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: adminHeaders })
  await api.delete(`/api/admin/users/${recruiterId}`)
  await api.dispose()
})

function collectErrors(page) {
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`))
  return errors
}

async function login(page, user) {
  await page.locator('#login-username').fill(user.username)
  await page.locator('#login-password').fill(user.password)
  await page.locator('#login-submit-btn').click()
}

async function logout(page) {
  // No mobile o menu fecha se o painel terminar de carregar com ele aberto
  await expect(async () => {
    const menu = page.locator('#admin-menu-toggle')
    const isOpen = await page.locator('#admin-sidebar').evaluate((el) => el.classList.contains('open'))
    if (!isOpen && (await menu.isVisible())) await menu.click({ timeout: 1000 })
    await page.locator('#admin-logout-btn').click({ timeout: 1000 })
  }).toPass({ timeout: 10_000 })
  await expect(page.locator('#admin-login-form')).toBeVisible()
}

const dashboard = (page) => page.locator('.metrics-grid .metric-value').first()

async function delayApi(page, pattern, nextDelay) {
  await page.route(pattern, async (route) => {
    await new Promise((r) => setTimeout(r, nextDelay()))
    await route.continue().catch(() => {})
  })
}

for (const [device, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`Sessão do RH (${device})`, () => {
    test.use({ viewport })

    test('login inicial, atualização da página e navegação pelos módulos', async ({ page }) => {
      const errors = collectErrors(page)
      await page.goto('/#/admin/login')
      await login(page, ADMIN)
      await expect(dashboard(page)).toBeVisible()
      await page.reload()
      await expect(dashboard(page)).toBeVisible()
      for (const path of ['jobs', 'candidates', 'talent-pool', 'departments', 'users']) {
        await page.goto(`/#/admin/${path}`)
        await expect(page.locator('.admin-body .data-card').first()).toBeVisible()
        await expect(page.locator('.admin-body .skeleton')).toHaveCount(0)
      }
      await logout(page)
      expect(errors).toEqual([])
    })

    test('logout com requisição pendente não apaga a tela de login', async ({ page }) => {
      const errors = collectErrors(page)
      await delayApi(page, '**/api/admin/stats', () => 1200)
      await page.goto('/#/admin/login')
      await login(page, ADMIN)
      await expect(page.locator('#admin-logout-btn')).toBeAttached()
      await logout(page)
      await page.waitForTimeout(1600)
      await expect(page.locator('#admin-login-form')).toBeVisible()
      await login(page, ADMIN)
      await expect(dashboard(page)).toBeVisible()
      expect(errors).toEqual([])
    })

    test('dez ciclos consecutivos de login e logout com latência variável', async ({ page }) => {
      test.setTimeout(90_000)
      const errors = collectErrors(page)
      let n = 0
      await delayApi(page, '**/api/admin/stats', () => [0, 900, 150, 600, 30][n++ % 5])
      await page.goto('/#/admin/login')
      for (let cycle = 1; cycle <= 10; cycle++) {
        await login(page, ADMIN)
        // Ciclos pares saem antes de o painel terminar de carregar
        if (cycle % 2) await expect(dashboard(page), `ciclo ${cycle}`).toBeVisible()
        else await expect(page.locator('#admin-logout-btn'), `ciclo ${cycle}`).toBeAttached()
        await logout(page)
      }
      await login(page, ADMIN)
      await expect(dashboard(page)).toBeVisible()
      expect(errors).toEqual([])
    })

    test('usuários diferentes no mesmo navegador não herdam perfil nem permissões', async ({ page }) => {
      const errors = collectErrors(page)
      await page.goto('/#/admin/login')
      await login(page, ADMIN)
      await expect(page.locator('.admin-user-role')).toContainText('Super Administrador')
      await logout(page)
      await login(page, RECRUITER)
      await expect(page.locator('.admin-user-role')).toContainText('Recrutador')
      await expect(page.locator('.admin-user-name')).toHaveText('Renata Sessão')
      await expect(page.locator('a[href="#/admin/users"]')).toHaveCount(0)
      await expect(dashboard(page)).toBeVisible()
      expect(errors).toEqual([])
    })
  })
}

test('token antigo deixa de ser aceito pelo servidor após o logout', async ({ page }) => {
  await page.goto('/#/admin/login')
  await login(page, ADMIN)
  await expect(dashboard(page)).toBeVisible()
  const token = await page.evaluate(() => localStorage.getItem('ael_admin_token'))
  const revoked = page.waitForResponse('**/api/admin/logout')
  await logout(page)
  expect((await revoked).status()).toBe(200)
  const res = await page.request.get('/api/admin/stats', { headers: { Authorization: `Bearer ${token}` } })
  expect(res.status()).toBe(401)
  expect(await page.evaluate(() => localStorage.getItem('ael_admin_token'))).toBeNull()
})

test('sessão vencida leva ao login e o novo login funciona de primeira', async ({ page }) => {
  await page.goto('/')
  const setToken = (exp) =>
    page.evaluate((e) => {
      const data = btoa(JSON.stringify({ user_id: 1, exp: e }))
      localStorage.setItem('ael_admin_token', `${data}.invalida`)
      localStorage.setItem('ael_admin_user', JSON.stringify({ user_id: 1, name: 'Antigo', access_level: 900 }))
    }, exp)

  // Vencida: mesmo entrando direto pela tela de login, o servidor recusa e não há laço
  await setToken(Date.now() - 1000)
  await page.goto('/#/admin/login')
  await expect(page.locator('.toast').first()).toContainText('sessão expirou')
  await expect(page.locator('#admin-login-form')).toBeVisible()

  // Recusada pelo servidor (revogada): 401 devolve ao login com aviso
  await setToken(Date.now() + 3_600_000)
  const rejected = page.waitForResponse((r) => r.url().includes('/api/admin/jobs') && r.status() === 401)
  await page.goto('/#/admin/jobs')
  await rejected
  await expect(page.locator('#admin-login-form')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('ael_admin_token'))).toBeNull()

  await login(page, ADMIN)
  await expect(dashboard(page)).toBeVisible()
})

test('acesso direto a rotas protegidas sem sessão mostra o login', async ({ page }) => {
  const errors = collectErrors(page)
  for (const path of ['/admin', '/admin/jobs', '/admin/jobs/1/edit', '/admin/candidates', '/admin/users']) {
    await page.goto(`/#${path}`)
    await expect(page.locator('#admin-login-form')).toBeVisible()
    await expect(page.locator('.admin-shell')).toHaveCount(0)
  }
  expect(errors).toEqual([])
})

test('falha temporária da API mostra erro com nova tentativa e mantém a sessão', async ({ page }) => {
  let failing = true
  await page.route('**/api/admin/stats', (route) => (failing ? route.abort() : route.continue()))
  await page.goto('/#/admin/login')
  await login(page, ADMIN)
  await expect(page.locator('.admin-body [role="alert"]')).toContainText('Não foi possível carregar')
  failing = false
  await page.locator('#admin-load-retry-btn').click()
  await expect(dashboard(page)).toBeVisible()
})

test('falha ao baixar o módulo da tela mostra recuperação, não tela branca', async ({ page }) => {
  let failing = true
  await page.route('**/assets/AdminJobs*.js', (route) => (failing ? route.abort() : route.continue()))
  await page.goto('/#/admin/login')
  await login(page, ADMIN)
  await expect(dashboard(page)).toBeVisible()
  await page.goto('/#/admin/jobs')
  await expect(page.locator('[data-route-retry]')).toBeVisible()
  await expect(page.locator('[data-route-refresh]')).toBeVisible()
  failing = false
  await page.locator('[data-route-refresh]').click()
  await expect(page.locator('#admin-jobs-tbody')).toBeVisible()
})

test('logout em outra aba encerra o painel nesta aba', async ({ context }) => {
  const a = await context.newPage()
  await a.goto('/#/admin/login')
  await login(a, ADMIN)
  await expect(dashboard(a)).toBeVisible()
  const b = await context.newPage()
  await b.goto('/#/admin')
  await expect(dashboard(b)).toBeVisible()
  await logout(b)
  await expect(a.locator('#admin-login-form')).toBeVisible()
})

test('logout e novo login funcionam com outra aba do painel aberta', async ({ context }) => {
  const a = await context.newPage()
  await a.goto('/#/admin/login')
  await login(a, ADMIN)
  await expect(dashboard(a)).toBeVisible()
  const b = await context.newPage()
  await b.goto('/#/admin')
  await expect(dashboard(b)).toBeVisible()

  for (let i = 0; i < 5; i++) {
    await a.bringToFront() // o navegador não desenha abas em segundo plano
    await logout(a)
    await expect(b.locator('#admin-login-form')).toBeVisible()
    await login(a, ADMIN)
    await expect(dashboard(a)).toBeVisible()
    await expect(dashboard(b)).toBeVisible()
  }
  expect(await a.evaluate(() => Boolean(localStorage.getItem('ael_admin_token')))).toBe(true)
})

test('login funciona com o relógio do computador adiantado', async ({ page }) => {
  await page.clock.setFixedTime(Date.now() + 3 * 24 * 3_600_000)
  await page.goto('/#/admin/login')
  await login(page, ADMIN)
  await expect(dashboard(page)).toBeVisible()
})

test('navegador sem replaceChildren exibe o site normalmente', async ({ page }) => {
  await page.addInitScript(() => delete Element.prototype.replaceChildren)
  await page.goto('/#/admin/login')
  await expect(page.locator('#admin-login-form')).toBeVisible()
})

test('sessão expirada ao salvar vaga não perde o texto digitado', async ({ page }) => {
  await page.goto('/#/admin/login')
  await login(page, ADMIN)
  await expect(dashboard(page)).toBeVisible()
  await page.goto('/#/admin/jobs/new')
  await page.locator('#job-title').fill('Vaga em rascunho')
  await page.locator('#job-department').selectOption({ index: 1 })
  await page.locator('#job-desc').fill('Texto longo digitado pelo RH')
  await page.route('**/api/admin/jobs', (route) => route.fulfill({ status: 401, json: { message: 'Sessão expirada.' } }))
  await page.locator('#job-submit-btn').click()
  await expect(page.locator('#admin-login-form')).toBeVisible()
  await page.unroute('**/api/admin/jobs')

  await login(page, ADMIN)
  await expect(dashboard(page)).toBeVisible()
  await page.goto('/#/admin/jobs/new')
  await expect(page.locator('#job-title')).toHaveValue('Vaga em rascunho')
  await expect(page.locator('#job-desc')).toHaveValue('Texto longo digitado pelo RH')
})

test('candidato com cadastro excluído volta ao login em vez de ficar preso no erro', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('ael_candidate_token', 'token-de-conta-excluida'))
  await page.route('**/api/talent-pool/me', (route) =>
    route.fulfill({ status: 404, json: { message: 'Perfil não encontrado.' } })
  )
  await page.goto('/#/candidato')
  await expect(page.locator('#cand-login-email')).toBeVisible()
})

test('usuário desativado não obtém token de download de currículo', async ({ playwright, baseURL }) => {
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: BYPASS })
  const user = { user_name: `e2e.inativo.${Date.now()}`, password: 'senhaTeste123' }
  const created = await api.post('/api/admin/users', {
    headers: adminHeaders,
    data: { ...user, first_name: 'Ivo', last_name: 'Inativo', access_level: 500 },
  })
  const id = (await created.json()).user_id
  const { token } = await (
    await api.post('/api/admin/login', { data: { username: user.user_name, password: user.password } })
  ).json()
  const mint = () =>
    api.post('/api/admin/attachments/999999/download-token', { headers: { Authorization: `Bearer ${token}` } })
  expect((await mint()).status()).toBe(404)
  await api.delete(`/api/admin/users/${id}`, { headers: adminHeaders })
  expect((await mint()).status()).toBe(401)
  await api.dispose()
})
