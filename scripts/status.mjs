// Prints what exists and what is proven. It reads the check files, the planned list and the
// proof file of the last test run. It writes nothing.
import { execSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { planned } from '../src/checks/planned.ts'
import { checkFiles, proofPath, root, sourceHash } from './lib.mjs'

const git = cmd => { try { return execSync('git ' + cmd, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' } }
const now = new Date()
const stamp = now.toISOString().slice(0, 10) + ' ' + now.toTimeString().slice(0, 5)
console.log(`badday status   ${stamp}   branch ${git('rev-parse --abbrev-ref HEAD') || 'none'}, ${git('rev-list --count HEAD') || 0} commits\n`)

let proof = null
try { proof = JSON.parse(readFileSync(proofPath, 'utf8')) } catch {}
const current = proof && proof.source === sourceHash()

const plannedNames = Object.values(planned).flat()
const built = checkFiles()
let provenCount = 0
console.log(`${'pack'.padEnd(12)}${'check'.padEnd(28)}${'broken'.padEnd(9)}${'fixed'.padEnd(9)}proven`)
for (const [pack, name] of built) {
  const p = proof?.checks?.[name]
  let proven = 'not run'
  if (p && !current) proven = 'NO, the code changed after the last test run'
  else if (p && p.broken === 'fail' && p.fixed === 'pass') { proven = 'yes'; provenCount++ }
  else if (p) proven = p.broken !== 'fail' ? `NO, the broken fixture gives ${p.broken}` : `NO, the fixed fixture gives ${p.fixed}`
  const note = plannedNames.includes(name) ? '' : '   (not in planned.ts)'
  console.log(`${pack.padEnd(12)}${name.padEnd(28)}${(p?.broken ?? '-').padEnd(9)}${(p?.fixed ?? '-').padEnd(9)}${proven}${note}`)
}
const missing = plannedNames.filter(n => !built.some(([, name]) => name === n))
console.log(`\nproven ${provenCount} of ${plannedNames.length} planned, ${built.length} built, ${missing.length} not started`)
if (proof?.wrapped && current) {
  const rows = Object.entries(proof.wrapped)
  const off = rows.filter(([, p]) => !p.expected).map(([name]) => name)
  console.log(`wrapped dialect: ${rows.length - off.length} of ${rows.length} checks as expected${off.length ? '. Not as expected: ' + off.join(', ') : ''}`)
}
console.log(proof
  ? `last test run ${proof.at.slice(0, 16).replace('T', ' ')} UTC, ${current ? 'on the current code' : 'on older code, run pnpm test'}`
  : 'no test run yet, run pnpm test')

try {
  const handoff = statSync(join(root, 'HANDOFF.md')).mtimeMs
  const lastCommit = Number(git('log -1 --format=%ct')) * 1000
  console.log(handoff >= lastCommit ? 'HANDOFF.md: written after the last commit' : 'HANDOFF.md: older than the last commit, update it')
} catch { console.log('HANDOFF.md: missing') }
