// scripts/agent-stack.mjs — the agent Supabase stack (Brief §7 step 1c).
//
//   npm run agent:start    generate .supabase-agent/ from supabase/ and start the stack
//   npm run agent:status   show the agent stack's URLs (never the dev stack's)
//   npm run agent:env      write .env.test for an AGENT worktree (refuses where .env.local exists)
//   npm run agent:reset    baseline reset: drop the agent DB, re-apply migrations + seed.sql
//   npm run agent:stop     stop the agent stack (data is discarded with --no-backup)
//
// Isolation, by construction:
//   - every supabase CLI call here passes --workdir .supabase-agent, whose
//     config.toml has project_id "dcr-agent" and only 55xxx/8183 ports
//     (scripts/agent-stack-config.mjs). The dev stack is "dcr" on 54xxx.
//   - before every command the generated config is re-checked: right project
//     id, and no port shared with supabase/config.toml. Any mismatch aborts.
//   - .supabase-agent/ is regenerated from supabase/ on start and reset, so
//     migrations and seed.sql are always the committed ones.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AGENT_APP_PORT,
  AGENT_PROJECT_ID,
  AGENT_WORKDIR,
  boundPorts,
  projectIdOf,
  toAgentConfig,
} from './agent-stack-config.mjs'
import { readStackEnvLines } from './lib/stack-env.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEV_SUPABASE = join(REPO_ROOT, 'supabase')
const WORKDIR = join(REPO_ROOT, AGENT_WORKDIR)
const AGENT_SUPABASE = join(WORKDIR, 'supabase')
const WORKDIR_ARGS = ['--workdir', WORKDIR]

function die(msg) {
  console.error(`[agent-stack] ${msg}`)
  process.exit(1)
}

/** Rebuild .supabase-agent/supabase from the committed supabase/ folder. */
function generate() {
  // Keep .temp (CLI state for the running stack); replace everything else.
  mkdirSync(AGENT_SUPABASE, { recursive: true })
  for (const name of ['migrations', 'seed.sql', 'config.toml']) {
    rmSync(join(AGENT_SUPABASE, name), { recursive: true, force: true })
  }
  cpSync(join(DEV_SUPABASE, 'migrations'), join(AGENT_SUPABASE, 'migrations'), { recursive: true })
  cpSync(join(DEV_SUPABASE, 'seed.sql'), join(AGENT_SUPABASE, 'seed.sql'))
  const devToml = readFileSync(join(DEV_SUPABASE, 'config.toml'), 'utf8')
  writeFileSync(join(AGENT_SUPABASE, 'config.toml'), toAgentConfig(devToml))
}

/** Abort unless the generated config is the agent stack and shares no port with dev. */
function preflight() {
  const agentPath = join(AGENT_SUPABASE, 'config.toml')
  if (!existsSync(agentPath)) die(`${AGENT_WORKDIR} not generated yet. Run: npm run agent:start`)
  const agentToml = readFileSync(agentPath, 'utf8')
  const devToml = readFileSync(join(DEV_SUPABASE, 'config.toml'), 'utf8')
  const id = projectIdOf(agentToml)
  if (id !== AGENT_PROJECT_ID) die(`refusing: ${agentPath} has project_id "${id}", not "${AGENT_PROJECT_ID}"`)
  const devPorts = new Set(boundPorts(devToml))
  const shared = boundPorts(agentToml).filter((p) => devPorts.has(p))
  if (shared.length) die(`refusing: agent config shares port(s) ${shared.join(', ')} with the dev stack`)
}

function supabase(args) {
  execFileSync('npx', ['supabase', ...args, ...WORKDIR_ARGS], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
}

function writeEnv() {
  // Human lanes hold .env.local (live cloud keys) and their own dev-stack
  // .env.test. Agent worktrees hold neither .env.local nor a dev .env.test,
  // so this only ever writes in an agent worktree.
  if (existsSync(join(REPO_ROOT, '.env.local'))) {
    die(
      'refusing: .env.local exists here, so this is a human lane, not an agent worktree.\n' +
        '  Agent worktrees never hold .env.local. Overwriting this .env.test would point the\n' +
        '  lane\'s E2E runs at the agent stack. Run agent:env from the agent worktree instead.',
    )
  }
  let lines
  try {
    lines = readStackEnvLines(WORKDIR_ARGS)
  } catch (err) {
    die(`${err.message} (npm run agent:start)`)
  }
  // The values must point at the agent stack. A dev-stack port here means
  // the CLI resolved the wrong project, so stop before anything is written.
  const api = lines.find((l) => l.startsWith('VITE_SUPABASE_URL='))
  if (!api || !api.includes(':55321')) die(`refusing: agent status returned ${api ?? 'no API URL'}`)
  lines.push(`E2E_APP_PORT="${AGENT_APP_PORT}"`)
  writeFileSync(join(REPO_ROOT, '.env.test'), lines.join('\n') + '\n')
  console.log(`[agent-stack] .env.test written (agent stack, app port ${AGENT_APP_PORT})`)
}

const cmd = process.argv[2]
try {
  switch (cmd) {
    case 'start':
      generate()
      preflight()
      supabase(['start'])
      break
    case 'status':
      preflight()
      supabase(['status'])
      break
    case 'env':
      preflight()
      writeEnv()
      break
    case 'reset':
      // Regenerate first so the reset applies the committed migrations + seed.
      generate()
      preflight()
      supabase(['db', 'reset', '--local'])
      break
    case 'stop':
      preflight()
      supabase(['stop', '--no-backup'])
      break
    default:
      die(`usage: node scripts/agent-stack.mjs <start|status|env|reset|stop>`)
  }
} catch (err) {
  // execFileSync already streamed the CLI's own output; just keep the exit code.
  die(`supabase ${cmd} failed (exit ${err.status ?? '?'})`)
}
