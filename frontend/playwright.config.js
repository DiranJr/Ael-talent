import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './test/e2e',
  timeout: 30 * 1000,
  expect: {
    timeout: 5000,
  },
  fullyParallel: false,
  retries: 0,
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
      // Motor do Safari com perfil de iPhone (viewport, toque, user agent): fluxo de upload do cadastro
      name: 'webkit-iphone',
      testMatch: /registration-uploads\.spec\.js/,
      use: { ...devices['iPhone 13'] },
    },
  ],
})
