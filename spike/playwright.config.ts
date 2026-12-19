// Spike-only Playwright config: runs probe/grid-probe.spec.ts against both prototypes,
// on the production build served at 127.0.0.1:5175. Needs no Supabase.
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './probe',
  outputDir: './probe-results/artifacts',
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:5175', viewport: { width: 1500, height: 900 } },
  projects: [
    { name: 'a', use: { ...devices['Desktop Chrome'], viewport: { width: 1500, height: 900 } } },
    { name: 'c', use: { ...devices['Desktop Chrome'], viewport: { width: 1500, height: 900 } } },
  ],
  webServer: {
    command: 'npx vite build --config spike/vite.config.ts && npx vite preview --config spike/vite.config.ts',
    cwd: '..',
    url: 'http://127.0.0.1:5175/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
