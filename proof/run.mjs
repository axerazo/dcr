import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mutants } from './mutants.mjs'

const [mode, shard = '1', shards = '1'] = process.argv.slice(2)
function plant({ name, edits }) {
  for (const [file, find, replace] of edits) {
    const src = readFileSync(file, 'utf8')
    const hits = src.split(find).length - 1
    if (hits !== 1) throw new Error(`${name}: ${hits} matches in ${file} for ${find}`)
    writeFileSync(file, src.replace(find, () => replace))
  }
}
const revert = () => execFileSync('git', ['checkout', '-q', '--', 'src'])

if (mode === 'check') {
  for (const mutant of mutants) { plant(mutant); if (process.argv[3] === 'tsc') { const r = spawnSync('npx', ['tsc', '-p', 'tsconfig.app.json', '--noEmit'], { encoding: 'utf8' }); if (r.status) console.log(mutant.name, r.stdout) } revert() }
  console.log(`${mutants.length} planted bugs match`)
  process.exit()
}

let bad = 0
const rows = []
for (const [i, mutant] of mutants.entries()) {
  if (i % Number(shards) !== Number(shard) - 1) continue
  plant(mutant)
  const run = spawnSync('npx', ['playwright', 'test', mutant.spec, '--retries=0', '--workers=1', '--reporter=list'], { encoding: 'utf8' })
  revert()
  const out = run.stdout + run.stderr
  const lines = out.split('\n').filter((l) => /^ *> +\d+ \|/.test(l)).map((l) => l.trim())
  const caught = lines.length > 0 && lines.every((l) => l.includes(`oracle: CUJ-02 ${mutant.line}`))
  if (!caught) bad++
  rows.push(`${caught ? 'CAUGHT' : 'NOT CAUGHT'} | ${mutant.line} | ${mutant.name} | ${lines.join(' / ') || 'no failing line'}`)
  console.log(`\n===== ${rows.at(-1)}`)
  console.log(out.split('\n').filter((l) => !l.includes('[WebServer]')).slice(-90).join('\n'))
}
console.log('\n########## RESULTS\n' + rows.join('\n'))
process.exit(bad ? 1 : 0)
