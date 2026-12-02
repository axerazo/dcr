// scripts/lib/stack-env.mjs
//
// Reads a running local Supabase stack's URLs and keys (`supabase status -o env`)
// and renders them as the .env.test lines the E2E suite is contracted to read
// (see e2e/fixtures/env.ts). Shared by write-env-test.mjs (dev stack) and
// agent-stack.mjs (agent stack) so the two can never drift apart.
import { execFileSync } from 'node:child_process'

const MAP = {
  API_URL: 'VITE_SUPABASE_URL',
  ANON_KEY: 'VITE_SUPABASE_ANON_KEY',
  SERVICE_ROLE_KEY: 'SUPABASE_SERVICE_ROLE_KEY',
  DB_URL: 'SUPABASE_DB_URL',
}

/**
 * @param {string[]} extraArgs  extra CLI args, e.g. ['--workdir', '.supabase-agent']
 * @returns {string[]} the .env.test lines, or throws if the stack isn't running
 */
export function readStackEnvLines(extraArgs = []) {
  const raw = execFileSync('npx', ['supabase', 'status', '-o', 'env', ...extraArgs], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'], // capture stderr instead of inheriting
  })

  const out = []
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)="?(.*?)"?$/)
    if (m && MAP[m[1]]) out.push(`${MAP[m[1]]}="${m[2]}"`)
  }

  if (out.length !== 4) {
    throw new Error(`Expected 4 vars, got ${out.length}. Is the stack running?`)
  }

  // Shadow VITE_* values that exist only in .env.local. Vite merges env files and
  // mode-specific keys win only on conflict, so any key absent here is inherited
  // from .env.local straight into the test-mode browser bundle.
  out.push('VITE_ANTHROPIC_API_KEY="dummy-not-a-real-credential"')
  return out
}
