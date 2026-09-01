import { defineConfig, devices } from '@playwright/test'

// Config dedicada à simulação de staging: usa host-resolver-rules do Chromium
// para resolver o domínio fictício sem precisar editar o hosts file do
// sistema (sem privilégio de administrador disponível neste ambiente).
export default defineConfig({
  testDir: './test/e2e',
  testMatch: /staging-check\.spec\.js/,
  timeout: 30 * 1000,
  expect: { timeout: 5000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    trace: 'on-first-retry',
    viewport: { width: 1280, height: 720 },
  },
  projects: [
    {
      name: 'chromium-staging',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: ['--host-resolver-rules=MAP talent-staging.test 127.0.0.1'],
        },
      },
    },
    {
      name: 'firefox-staging',
      use: {
        ...devices['Desktop Firefox'],
        ignoreHTTPSErrors: true,
        launchOptions: {
          firefoxUserPrefs: {
            // Firefox não tem um equivalente direto ao --host-resolver-rules
            // do Chromium; força TODA resolução DNS para 127.0.0.1, o que é
            // seguro aqui porque só o domínio de staging é acessado nesta suíte.
            'network.dns.forceResolve': '127.0.0.1',
          },
        },
      },
    },
  ],
})
