// ============================================================
// playwright.config.ts — DCR end-to-end suite (docs/e2e/TEST_PLAN.md §2).
//
// Importing ./e2e/fixtures/env runs the data-safety assertion at config load,
// i.e. before Playwright starts the web server or launches a browser. If the
// resolved Supabase URL is not loopback, the run dies here.
// ============================================================

import { defineConfig, devices } from '@playwright/test'
import { env } from './e2e/fixtures/env'
import { STORAGE_STATE_PATH } from './e2e/fixtures/paths'

const isCI = Boolean(process.env.CI)
// 5173 is the human lanes' port. An agent worktree's .env.test (written by
// `npm run agent:env`, loaded by the env import above) sets E2E_APP_PORT=5174,
// so an agent run never collides with a lane's dev server.
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 5173)
if (!Number.isInteger(APP_PORT) || APP_PORT <= 0) {
  throw new Error(`[e2e] E2E_APP_PORT must be a port number, got "${process.env.E2E_APP_PORT}"`)
}
const BASE_URL = `http://127.0.0.1:${APP_PORT}`
// The npm scripts pin --port 5173; a trailing --port overrides it (the last
// --port wins in the Vite CLI), and --strictPort still fails loudly if taken.
const portArg = APP_PORT === 5173 ? '' : ` -- --port ${APP_PORT}`

// Production build (vite build + vite preview) instead of the dev server, so
// what passes is what ships. On for CI (E2E_TARGET=preview) and for the
// pre-merge QA gate `npm run test:e2e:flake`, which npm identifies via
// npm_lifecycle_event. (npm runs scripts through cmd.exe on Windows, so a
// script can't portably set E2E_TARGET inline.)
const usePreview =
  process.env.E2E_TARGET === 'preview' ||
  process.env.npm_lifecycle_event === 'test:e2e:flake'

// Surfaced on every run so the target is never in doubt in a CI log.
console.log(`[e2e] Supabase target: ${env.supabaseUrl}`)
console.log(`[e2e] App target: ${usePreview ? 'production build (vite preview)' : 'dev server'} on ${BASE_URL}`)

export default defineConfig({
  testDir: './e2e',

  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  // Deliberately serial in CI to start with. Per-test isolation is designed in
  // (own user, own account, own register) but not yet proven under contention;
  // parallelism gets turned up on purpose later, not debugged on day one.
  workers: isCI ? 1 : undefined,

  reporter: isCI
    ? [['github'], ['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],

  use: {
    // baseURL is a `use` option in Playwright, not a top-level one.
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // The production build registers a PWA service worker, and requests it makes
    // bypass page.route(). Blocking it keeps network mocks reliable; the dev
    // server never registers one, so this is a no-op there.
    serviceWorkers: 'block',
  },

  projects: [
    {
      name: 'setup',
      testMatch: /.*\.setup\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium',
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        storageState: STORAGE_STATE_PATH,
      },
    },
  ],

  webServer: {
    // --mode test makes Vite load .env.test, which overrides .env.local and so
    // points the app at the local stack instead of the live cloud project.
    // Preview always rebuilds first, so a stale dist/ can never be tested.
    command: usePreview
      ? `npm run build:test && npm run preview:test${portArg}`
      : `npm run dev:test${portArg}`,
    url: BASE_URL,
    // Never reuse in preview mode: a dev server already on :5173 would silently
    // stand in for the build under test. strictPort makes that a loud failure.
    reuseExistingServer: !isCI && !usePreview,
    // Cold Vite starts (first dep pre-bundle) are slow; 120s keeps CI honest
    // without turning a slow boot into a flaky failure.
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
