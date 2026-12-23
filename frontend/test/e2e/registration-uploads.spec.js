/**
 * Hotfix de upload: candidatura e cadastro pelo Banco de Talentos com foto + currículo
 * na mesma requisição ("Envie apenas um arquivo por vez." não pode mais aparecer).
 * Roda em desktop e mobile no Chromium e, no projeto webkit-iphone, no motor do Safari.
 * Requer API + build servidos em BASE_URL, NODE_ENV=test e banco de testes descartável.
 */
import { expect, test } from '@playwright/test'

const TAG = Date.now()
const PASSWORD = 'senhaTeste123'

const pad = (head, size = 4096) => Buffer.concat([Buffer.from(head), Buffer.alloc(size - head.length, 0x20)])
const PHOTO = { name: 'foto.png', mimeType: 'image/png', buffer: pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }
const RESUMES = {
  pdf: { name: 'curriculo.pdf', mimeType: 'application/pdf', buffer: pad('%PDF-1.4\n% curriculo ficticio\n') },
  docx: {
    name: 'curriculo.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: pad(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml word/')])),
  },
}

function collectErrors(page) {
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`))
  return errors
}

/** Avança uma etapa e espera a tela seguinte (evita clicar no botão da etapa anterior) */
async function nextStep(page, step) {
  await page.locator('#next-step-btn').click()
  await expect(page.getByText(`Etapa ${step} de 6`)).toBeVisible({ timeout: 15_000 })
  // A troca de etapa rola a página até o topo com animação: clicar antes de ela terminar
  // acerta outro ponto da tela (no WebKit a animação ainda corre aqui). Espera a rolagem parar.
  await expect
    .poll(() => page.evaluate(() => new Promise((ok) => {
      const y = window.scrollY
      setTimeout(() => ok(window.scrollY === y), 150)
    })))
    .toBe(true)
}

/** Preenche as 6 etapas do formulário; arquivos opcionais */
async function fillRegistration(page, email, { photo, resume } = {}) {
  await page.locator('#tp-first-name').fill('Upload')
  await page.locator('#tp-last-name').fill('Navegador')
  await page.locator('#tp-email').fill(email)
  await page.locator('#tp-phone').fill('94999990000')
  await page.locator('#tp-city').fill('Parauapebas')
  await page.locator('#tp-password').fill(PASSWORD)
  await page.locator('#tp-password-confirm').fill(PASSWORD)
  if (photo) {
    await page.locator('#tp-photo-input').setInputFiles(photo)
    await expect(page.locator('#tp-photo-preview-wrap img')).toHaveCount(1)
  }
  await nextStep(page, 2)
  // Marca uma área ainda não marcada (na candidatura por vaga, a do departamento já vem marcada)
  await page.locator('#tp-interest-area .category-chip:not(:has(input:checked))').first().click()
  await expect(page.locator('#tp-interest-area input:checked')).not.toHaveCount(0)
  await page.locator('#tp-desired-role').fill('Técnico de Segurança')
  await nextStep(page, 3)
  await page.locator('.edu-level').first().selectOption('Técnico Completo')
  await page.locator('.edu-course').first().fill('Segurança do Trabalho')
  await nextStep(page, 4)
  await page.locator('#tp-notes').fill('Perfil fictício de teste automatizado de upload.')
  await page.locator('.exp-role').first().fill('Técnico')
  await page.locator('.exp-company').first().fill('Empresa Fictícia')
  await nextStep(page, 5)
  await nextStep(page, 6)
  if (resume) await page.locator('#tp-resume').setInputFiles(resume)
  await page.locator('#tp-consent').check()
}

/** Perfil salvo, conferido pela API com login do próprio candidato */
async function savedProfile(page, email) {
  const login = await page.request.post('/api/talent-pool/login', { data: { email, password: PASSWORD } })
  expect(login.status()).toBe(200)
  const { token } = await login.json()
  const me = await page.request.get('/api/talent-pool/me', { headers: { Authorization: `Bearer ${token}` } })
  return (await me.json()).candidate
}

for (const [device, viewport] of Object.entries({
  desktop: { width: 1280, height: 720 },
  mobile: { width: 375, height: 740 },
})) {
  test.describe(`Upload no cadastro do Banco de Talentos (${device})`, () => {
    // No projeto webkit-iphone o dispositivo (viewport, toque, user agent) já vem do iPhone
    test.beforeEach(async ({ page }, testInfo) => {
      if (testInfo.project.name !== 'webkit-iphone') await page.setViewportSize(viewport)
    })

    test('candidatura a uma vaga com foto e currículo PDF na mesma requisição', async ({ page }, testInfo) => {
      test.setTimeout(90_000)
      test.skip(testInfo.project.name === 'webkit-iphone' && device === 'desktop', 'iPhone: só o viewport do aparelho')
      const errors = collectErrors(page)
      const email = `e2e.upload.vaga.${device}.${testInfo.project.name}.${TAG}@example.com`
      const { jobs } = await (await page.request.get('/api/jobs')).json()
      expect(jobs.length).toBeGreaterThan(0)
      const job = jobs[0]

      const registerResponse = page.waitForResponse((r) => r.url().includes('/api/talent-pool/register'))
      await page.goto(`/#/jobs/${job.joborder_id}/apply`)
      await fillRegistration(page, email, { photo: PHOTO, resume: RESUMES.pdf })
      await page.locator('#submit-talent-btn').click()
      const response = await registerResponse
      expect(response.status()).toBe(200)
      await expect(page.getByText('Candidatura Enviada com Sucesso!')).toBeVisible()
      await expect(page.getByText('Envie apenas um arquivo por vez')).toHaveCount(0)

      const profile = await savedProfile(page, email)
      expect(profile.resume_filename).toBe('curriculo.pdf')
      expect(profile.photo_url).toBeTruthy()
      // A foto salva abre pelo link assinado
      expect((await page.request.get(profile.photo_url)).status()).toBe(200)
      await page.screenshot({ path: `test-results/upload-vaga-${device}-${testInfo.project.name}.png`, fullPage: true })

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      expect(errors).toEqual([])
    })

    test('cadastro no Banco de Talentos com foto e currículo DOCX', async ({ page }, testInfo) => {
      test.setTimeout(90_000)
      test.skip(testInfo.project.name === 'webkit-iphone' && device === 'desktop', 'iPhone: só o viewport do aparelho')
      const errors = collectErrors(page)
      const email = `e2e.upload.banco.${device}.${testInfo.project.name}.${TAG}@example.com`

      await page.goto('/#/talent-pool/register')
      await fillRegistration(page, email, { photo: PHOTO, resume: RESUMES.docx })
      await page.locator('#submit-talent-btn').click()
      await expect(page.getByText('Perfil Cadastrado com Sucesso!')).toBeVisible()

      const profile = await savedProfile(page, email)
      expect(profile.resume_filename).toBe('curriculo.docx')
      expect(profile.photo_url).toBeTruthy()
      expect(errors).toEqual([])
    })
  })
}
