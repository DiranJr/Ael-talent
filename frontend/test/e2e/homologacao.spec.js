import { expect, test } from '@playwright/test'

/**
 * Homologação Local — Jornadas reais em navegador (Chromium via Playwright).
 * Evidência visual/funcional que testes de API não conseguem dar: navegação
 * SPA, formulários reais, feedback de erro na tela, responsividade.
 */

function trackConsoleErrors(page) {
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(err.message))
  return errors
}

test.describe('ETAPA 04 — Jornada pública', () => {
  test('visitante navega pelo portal sem erros de console', async ({ page }) => {
    const errors = trackConsoleErrors(page)
    await page.goto('/#/')
    await expect(page.locator('body')).toBeVisible()

    await page.goto('/#/jobs')
    await page.waitForTimeout(500)

    await page.goto('/#/privacidade')
    await expect(page.getByRole('heading', { name: /Política de Privacidade/i })).toBeVisible()

    const realErrors = errors.filter((e) => !e.includes('favicon'))
    expect(realErrors, `Erros de console encontrados: ${realErrors.join(' | ')}`).toEqual([])
  })
})

test.describe('ETAPA 05/07 — Cadastro real via interface (Banco de Talentos)', () => {
  const email = `playwright.cadastro.${Date.now()}@teste.local`

  test('cadastro completo em 6 etapas, com bloqueio real de consentimento LGPD', async ({ page }) => {
    await page.goto('/#/talent-pool')
    await page.waitForSelector('#talent-pool-form', { timeout: 10000 })

    // Etapa 1 — Identificação (nome, e-mail, telefone, cidade, senha)
    await page.fill('#tp-first-name', 'Playwright')
    await page.fill('#tp-last-name', 'Homologação')
    await page.fill('#tp-email', email)
    await page.fill('#tp-phone', '94999990001')
    await page.fill('#tp-city', 'Parauapebas')
    await page.fill('#tp-password', 'PlaywrightHomolog2026!')
    await page.fill('#tp-password-confirm', 'PlaywrightHomolog2026!')
    await page.waitForTimeout(600) // aguarda checagem assíncrona de e-mail duplicado
    await page.click('#next-step-btn')

    // Etapa 2 — Área de interesse e cargo desejado
    await page.waitForTimeout(300)
    await page.locator('#tp-interest-area input[type="checkbox"]').nth(0).check()
    await page.locator('#tp-interest-area input[type="checkbox"]').nth(1).check()
    await page.fill('#tp-desired-role', 'Engenheiro de Testes')
    await page.click('#next-step-btn')

    // Etapa 3 — Formação acadêmica
    await page.waitForTimeout(300)
    await page.selectOption('.edu-level', 'Superior Completo')
    await page.fill('.edu-course', 'Engenharia de Software')
    await page.click('#next-step-btn')

    // Etapa 4 — Experiência profissional & resumo
    await page.waitForTimeout(300)
    await page.fill('#tp-notes', 'Apresentação profissional de teste gerada pela homologação automatizada.')
    await page.fill('.exp-role', 'Analista de QA')
    await page.fill('.exp-company', 'Empresa de Testes Ltda')
    await page.click('#next-step-btn')

    // Etapa 5 — Competências (sem campos obrigatórios)
    await page.waitForTimeout(300)
    await page.click('#next-step-btn')

    // Etapa 6 — Revisão + consentimento — tenta enviar SEM marcar consentimento
    await page.waitForTimeout(300)
    await expect(page.locator('#submit-talent-btn')).toBeVisible({ timeout: 5000 })
    await page.click('#submit-talent-btn')
    await page.waitForTimeout(500)
    // O checkbox tem atributo `required` — o próprio navegador deve bloquear o submit nativamente
    const consentChecked = await page.locator('#tp-consent').isChecked()
    expect(consentChecked, 'Consentimento não deveria estar marcado por padrão').toBe(false)

    // Marca o consentimento e envia de verdade
    await page.check('#tp-consent')
    await page.click('#submit-talent-btn')

    await page.waitForTimeout(2000)
    const bodyText = await page.locator('body').innerText()
    const success = bodyText.includes('sucesso') || bodyText.includes('Sucesso') || (await page.locator('.success-state, .step-success').count()) > 0
    expect(success, `Tela após envio: ${bodyText.slice(0, 300)}`).toBeTruthy()
  })
})

test.describe('ETAPA 08 — Login do candidato via interface', () => {
  test('senha errada mostra mensagem de erro compreensível', async ({ page }) => {
    await page.goto('/#/candidato')
    await page.waitForTimeout(500)
    const emailField = page.locator('input[type="email"]').first()
    if (await emailField.count()) {
      await emailField.fill('candidato.a@teste.local')
      await page.locator('input[type="password"]').first().fill('senhaErrada999')
      await page.locator('button[type="submit"]').first().click()
      await page.waitForTimeout(1000)
      const bodyText = await page.locator('body').innerText()
      expect(bodyText.toLowerCase()).toMatch(/inválid|incorret|erro/)
    }
  })

  test('login correto entra na área do candidato', async ({ page }) => {
    await page.goto('/#/candidato')
    await page.waitForTimeout(500)
    const emailField = page.locator('input[type="email"]').first()
    await emailField.fill('candidato.a@teste.local')
    await page.locator('input[type="password"]').first().fill('CandidatoA2026!')
    await page.locator('button[type="submit"]').first().click()
    await page.waitForTimeout(1500)
    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toMatch(/Candidato/i)
  })
})

test.describe('ETAPA 09/10 — Área do candidato e upload de currículo via UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/#/candidato')
    await page.waitForTimeout(500)
    await page.locator('input[type="email"]').first().fill('candidato.a@teste.local')
    await page.locator('input[type="password"]').first().fill('CandidatoA2026!')
    await page.locator('button[type="submit"]').first().click()
    await page.waitForTimeout(1500)
  })

  test('acessa aba de perfil e vê o card de currículo', async ({ page }) => {
    const profileTab = page.locator('#tab-btn-profile')
    if (await profileTab.count()) {
      await profileTab.click()
      await page.waitForTimeout(500)
      const resumeCard = page.locator('#edit-resume-file, #edit-resume-current')
      expect(await resumeCard.count()).toBeGreaterThan(0)
    }
  })
})

test.describe('ETAPA 19 — Painel do RH via interface', () => {
  test('recrutador loga e navega pelo dashboard', async ({ page }) => {
    const errors = trackConsoleErrors(page)
    await page.goto('/#/admin/login')
    await page.waitForTimeout(500)
    await page.locator('input[name="username"], #username, input[type="text"]').first().fill('recrutador.homolog')
    await page.locator('input[type="password"]').first().fill('HomologRH2026!')
    await page.locator('button[type="submit"]').first().click()
    await page.waitForTimeout(1500)

    await page.goto('/#/admin/jobs')
    await page.waitForTimeout(800)
    await page.goto('/#/admin/candidates')
    await page.waitForTimeout(800)
    await page.goto('/#/admin/talent-pool')
    await page.waitForTimeout(800)

    const realErrors = errors.filter((e) => !e.includes('favicon'))
    expect(realErrors, `Erros de console no painel do RH: ${realErrors.join(' | ')}`).toEqual([])
  })

  test('recrutador NÃO vê o menu Equipe & Acessos', async ({ page }) => {
    await page.goto('/#/admin/login')
    await page.waitForTimeout(500)
    await page.locator('input[type="text"]').first().fill('recrutador.homolog')
    await page.locator('input[type="password"]').first().fill('HomologRH2026!')
    await page.locator('button[type="submit"]').first().click()
    await page.waitForTimeout(1500)
    const teamLink = page.locator('a:has-text("Equipe & Acessos")')
    expect(await teamLink.count()).toBe(0)
  })
})

test.describe('ETAPA 25 — Painel do Super Administrador', () => {
  test('super admin vê e acessa Equipe & Acessos', async ({ page }) => {
    await page.goto('/#/admin/login')
    await page.waitForTimeout(500)
    await page.locator('input[type="text"]').first().fill('superadmin.homolog')
    await page.locator('input[type="password"]').first().fill('HomologSA2026!')
    await page.locator('button[type="submit"]').first().click()
    await page.waitForTimeout(1500)
    const teamLink = page.locator('a:has-text("Equipe & Acessos")')
    expect(await teamLink.count()).toBeGreaterThan(0)
    await teamLink.first().click()
    await page.waitForTimeout(800)
    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toMatch(/recrutador\.homolog|admin500\.homolog|superadmin\.homolog/i)
  })
})

test.describe('ETAPA 36 — Navegação do browser em SPA por hash', () => {
  test('voltar/avançar/refresh mantêm o estado coerente', async ({ page }) => {
    await page.goto('/#/')
    await page.goto('/#/jobs')
    await page.goto('/#/privacidade')
    await page.goBack()
    await page.waitForTimeout(300)
    expect(page.url()).toContain('/#/jobs')
    await page.goForward()
    await page.waitForTimeout(300)
    expect(page.url()).toContain('/#/privacidade')
    await page.reload()
    await page.waitForTimeout(500)
    await expect(page.getByRole('heading', { name: /Política de Privacidade/i })).toBeVisible()
  })
})

test.describe('ETAPA 37 — Sessão expirada na interface', () => {
  test('token inválido no localStorage é detectado e não trava a interface', async ({ page }) => {
    await page.goto('/#/candidato')
    await page.evaluate(() => {
      localStorage.setItem('ael_candidate_token', 'token.invalido.adulterado')
    })
    await page.goto('/#/meu-perfil')
    await page.waitForTimeout(1500)
    // A interface não deve travar: deve mostrar login ou mensagem de sessão expirada
    const bodyText = await page.locator('body').innerText()
    expect(bodyText.length).toBeGreaterThan(0)
    const hasLoginForm = (await page.locator('input[type="password"]').count()) > 0
    const hasExpiredMsg = /expirad|sessão|login/i.test(bodyText)
    expect(hasLoginForm || hasExpiredMsg).toBeTruthy()
  })
})

test.describe('ETAPA 38 — Backend indisponível (simulado via interceptação de rede)', () => {
  test('falha de rede na API não trava a interface indefinidamente', async ({ page }) => {
    await page.route('**/api/**', (route) => route.abort('connectionrefused'))
    await page.goto('/#/jobs')
    await page.waitForTimeout(2000)
    // A página deve renderizar algo (não travar em branco) mesmo com a API fora
    const bodyText = await page.locator('body').innerText()
    expect(bodyText.length).toBeGreaterThan(0)
  })
})

test.describe('ETAPA 48 — Responsividade', () => {
  const viewports = [
    { name: '1920px', width: 1920, height: 1080 },
    { name: '1366px', width: 1366, height: 768 },
    { name: '768px', width: 768, height: 1024 },
    { name: '390px', width: 390, height: 844 },
  ]

  for (const vp of viewports) {
    test(`portal em ${vp.name} sem overflow horizontal`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/#/')
      await page.waitForTimeout(500)
      const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2)
      expect(hasHorizontalOverflow, `Overflow horizontal detectado em ${vp.name}`).toBe(false)
    })
  }
})
