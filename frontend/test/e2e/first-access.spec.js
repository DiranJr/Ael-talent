/**
 * Primeiro Acesso do candidato (auditoria de regressão).
 * Antes da correção, a tela de Primeiro Acesso chamava /set-password sem sessão e sempre
 * recebia 401: quem se candidatou sem senha não conseguia criar a senha.
 * Agora: e-mail → código de 6 dígitos (/first-access) → código + nova senha (/reset-password).
 * O código é lido da resposta da API de testes (NODE_ENV=test); nenhum e-mail real é enviado.
 */
import { expect, test } from '@playwright/test'

const TAG = Date.now()
const NEW_PASSWORD = 'PrimeiroAcesso2026!'
const BYPASS = { 'x-test-bypass': 'ael-test-suite' }

test('Candidato sem senha cria a senha pelo Primeiro Acesso e entra no painel', async ({ page, request }) => {
  const email = `primeiro_${TAG}@teste.invalid`

  // Candidatura sem conta: cria o cadastro sem senha
  const jobs = await (await request.get('/api/jobs')).json()
  const jobId = jobs.jobs?.[0]?.joborder_id
  test.skip(!jobId, 'Nenhuma vaga publicada no banco de testes')
  const applied = await request.post('/api/apply', {
    headers: BYPASS,
    data: { name: 'Primeiro Acesso', email, phone: '94999990000', joborder_id: jobId, consent_lgpd: true },
  })
  expect(applied.ok()).toBe(true)

  // Somente a API de testes devolve o código na resposta, e só com o cabeçalho das suítes
  await page.route('**/api/talent-pool/first-access', (route) =>
    route.continue({ headers: { ...route.request().headers(), ...BYPASS } })
  )

  await page.goto('/#/candidato')
  await page.locator('#cand-login-email').fill(email)
  await page.locator('#cand-login-password').fill('qualquerSenha1')
  await page.locator('#cand-login-btn').click()

  // O login detecta o primeiro acesso e abre o formulário já com o e-mail
  await expect(page.locator('#first-email')).toHaveValue(email)
  await expect(page.locator('#first-pass')).toHaveCount(0)

  const [codeResponse] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/talent-pool/first-access')),
    page.locator('#first-submit-btn').click(),
  ])
  expect(codeResponse.status()).toBe(200)
  const code = (await codeResponse.json()).dev_reset_token
  expect(code).toMatch(/^\d{6}$/)

  await expect(page.locator('#reset-token-input')).toBeVisible()
  await page.locator('#reset-token-input').fill(code)
  await page.locator('#reset-new-pass').fill(NEW_PASSWORD)
  await page.locator('#reset-pass-confirm').fill(NEW_PASSWORD)
  await page.locator('#reset-submit-btn').click()
  await expect(page.locator('#cand-logout-btn')).toBeVisible({ timeout: 15_000 })

  // A senha criada funciona em um novo login
  await page.locator('#cand-logout-btn').click()
  await page.locator('#cand-login-email').fill(email)
  await page.locator('#cand-login-password').fill(NEW_PASSWORD)
  await page.locator('#cand-login-btn').click()
  await expect(page.locator('#cand-logout-btn')).toBeVisible({ timeout: 15_000 })
})

test('Link de vaga encerrada avisa o candidato antes do cadastro', async ({ page }) => {
  // ID válido, mas sem vaga publicada: a API responde 404
  await page.goto('/#/jobs/999999999/apply')
  await expect(page.getByTestId('job-closed-notice')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('job-closed-notice')).toContainText('não está mais aceitando candidaturas')
  // O formulário do Banco de Talentos continua disponível
  await expect(page.locator('#tp-first-name')).toBeVisible()
})
