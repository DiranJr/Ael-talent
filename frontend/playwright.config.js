import { defineConfig, devices } from '@playwright/test'

/**
 * Projetos padrão (rodam no CI do GitHub, que instala Chromium e WebKit):
 *   chromium       — todos os specs (PW_CHANNEL=chrome usa o Chrome instalado)
 *   webkit-iphone  — upload do cadastro e compatibilidade, motor do Safari com perfil de iPhone
 *
 * Projetos extras (só com PW_EXTRA_BROWSERS=1; exigem navegadores que o CI não instala):
 *   firefox  — Firefox do Playwright (npx playwright install firefox)
 *   msedge   — Microsoft Edge instalado na máquina (channel msedge)
 *   webkit   — motor do Safari em desktop
 *   android  — Chromium com perfil de Pixel 7 (viewport, toque, user agent)
 * Ex.: PW_EXTRA_BROWSERS=1 npx playwright test --project=firefox
 *
 * Perfis de dispositivo são emulação (viewport, toque, user agent), não aparelhos físicos.
 */
const EXTRA_BROWSERS = process.env.PW_EXTRA_BROWSERS === '1'

const extraProjects = [
  { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  { name: 'msedge', use: { ...devices['Desktop Edge'], channel: 'msedge' } },
  { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  { name: 'android', use: { ...devices['Pixel 7'] } },
]

export default defineConfig({
  testDir: './test/e2e',
  timeout: 30 * 1000,
  expect: {
    timeout: 5000,
  },
  fullyParallel: false,
  retries: 0,
  // test.only esquecido no código não pode passar no CI
  forbidOnly: Boolean(process.env.CI),
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:3001',
    trace: 'on-first-retry',
    viewport: { width: 1280, height: 720 },
  },
  projects: [
    {
      name: 'chromium',
      // PW_CHANNEL=chrome usa o Chrome instalado em vez do Chromium do Playwright
      use: { ...devices['Desktop Chrome'], channel: process.env.PW_CHANNEL || undefined },
    },
    {
      // Motor do Safari com perfil de iPhone (viewport, toque, user agent): upload do cadastro e compatibilidade
      name: 'webkit-iphone',
      testMatch: /(registration-uploads|education-levels|experience-optional|browser-compat[\w-]*)\.spec\.js/,
      use: { ...devices['iPhone 13'] },
    },
    ...(EXTRA_BROWSERS ? extraProjects : []),
  ],
})
