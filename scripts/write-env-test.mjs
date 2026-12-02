// scripts/write-env-test.mjs — writes .env.test from the running DEV stack.
// The agent stack has its own command: `npm run agent:env` (scripts/agent-stack.mjs).
import { writeFileSync } from 'node:fs'
import { readStackEnvLines } from './lib/stack-env.mjs'

let out
try {
  out = readStackEnvLines()
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

writeFileSync('.env.test', out.join('\n') + '\n')
console.log('.env.test written')
