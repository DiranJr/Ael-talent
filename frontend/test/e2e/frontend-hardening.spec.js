/**
 * Endurecimento do frontend: IDs de vaga vindos da URL, escape de dados no
 * cabeçalho, formulário de vaga em celular e rascunho na troca de sessão.
 * Requer API + build servidos em BASE_URL, NODE_ENV=test e banco de testes descartável.
 */
import { expect, test } from '@playwright/test'

const ADMIN = { username: 'admin', password: 'admin' }
const XSS_ID = encodeURIComponent('"><img src=x onerror="window.__xss=1">')

function trackXss(page) {
  const dialogs = []
  page.on('dialog', async (d) => {
    dialogs.push(d.message())
    await d.dismiss()
  })
  return dialogs
}

async function adminLogin(page) {
  await page.goto('/#/admin/login')
  await page.locator('#login-username').fill(ADMIN.username)
  await page.locator('#login-password').fill(ADMIN.password)
  await page.locator('#login-submit-btn').click()
  await expect(page.locator('.metrics-grid')).toBeVisible()
}

test.describe('ID de vaga na URL', () => {
  for (const path of [`/#/jobs/${XSS_ID}`, `/#/jobs/${XSS_ID}/apply`, '/#/jobs/12abc', '/#/jobs/-1/apply']) {
    test(`ID inválido mostra "vaga não encontrada" sem executar nada: ${decodeURIComponent(path)}`, async ({
      page,
    }) => {
      const dialogs = trackXss(page)
      await page.goto(path)
      await expect(page.getByRole('heading', { name: 'Vaga não encontrada' })).toBeVisible()
      expect(await page.evaluate(() => window.__xss)).toBeUndefined()
      expect(dialogs).toEqual([])
      await expect(page.locator('#main-content img[src="x"]')).toHaveCount(0)
    })
  }

  test('ID inválido no painel de edição não abre o formulário', async ({ page }) => {
    const dialogs = trackXss(page)
    await adminLogin(page)
    await page.goto(`/#/admin/jobs/${XSS_ID}/edit`)
    await expect(page.getByRole('heading', { name: 'Vaga não encontrada' })).toBeVisible()
    await expect(page.locator('#admin-job-form')).toHaveCount(0)
    expect(await page.evaluate(() => window.__xss)).toBeUndefined()
    expect(dialogs).toEqual([])
  })
})

test('nome do candidato no cabeçalho é exibido como texto', async ({ page }) => {
  const dialogs = trackXss(page)
  await page.goto('/#/')
  await page.evaluate(() => {
    localStorage.setItem('ael_candidate_user', JSON.stringify({ name: '<img src=x onerror="window.__xss=2"> Silva' }))
    localStorage.setItem('ael_candidate_token', 'token-falso-e2e')
  })
  await page.reload()
  await expect(page.locator('#header-nav .nav-link[data-route="/candidato"]')).toContainText('<img')
  await expect(page.locator('#site-header img[src="x"]')).toHaveCount(0)
  expect(await page.evaluate(() => window.__xss)).toBeUndefined()
  expect(dialogs).toEqual([])
  await page.evaluate(() => {
    localStorage.removeItem('ael_candidate_token')
    localStorage.removeItem('ael_candidate_user')
  })
})

test.describe('Formulário de vaga no celular (375px)', () => {
  test.use({ viewport: { width: 375, height: 740 } })

  test('campos visíveis e dentro da largura da tela', async ({ page }) => {
    await adminLogin(page)
    await page.goto('/#/admin/jobs/new')
    await expect(page.locator('#admin-job-form')).toBeVisible()
    for (const id of ['#job-title', '#job-department', '#job-recruiter', '#job-type', '#job-city', '#job-state', '#job-openings']) {
      const field = page.locator(id)
      await field.scrollIntoViewIfNeeded()
      await expect(field).toBeVisible()
      const box = await field.boundingBox()
      expect(box.width, `${id} largura`).toBeGreaterThan(60)
      expect(box.x, `${id} início`).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, `${id} fim`).toBeLessThanOrEqual(375)
    }
    // Sem rolagem horizontal na página
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  })
})

test('logout em outra aba guarda o rascunho da vaga e o devolve após novo login', async ({ page, context }) => {
  const title = `Rascunho E2E ${Date.now()}`
  await adminLogin(page)
  await page.goto('/#/admin/jobs/new')
  await page.locator('#job-title').fill(title)

  // Outra aba encerra a sessão: esta aba volta ao login sem perder o que foi digitado
  const other = await context.newPage()
  await other.goto('/#/')
  await other.evaluate(() => {
    localStorage.removeItem('ael_admin_token')
    localStorage.removeItem('ael_admin_user')
  })
  await expect(page.locator('#admin-login-form')).toBeVisible()
  await other.close()

  await page.locator('#login-username').fill(ADMIN.username)
  await page.locator('#login-password').fill(ADMIN.password)
  await page.locator('#login-submit-btn').click()
  await expect(page.locator('.metrics-grid')).toBeVisible()
  await page.goto('/#/admin/jobs/new')
  await expect(page.locator('#job-title')).toHaveValue(title)
})
