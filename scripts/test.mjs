// Runs every check on both fixtures and writes .badday/proof.json.
// A check is proven when it fails on shop-broken and passes on shop-fixed, in every run.
//   pnpm test                              one run of every check
//   pnpm test --repeat 20                  20 runs, for checks that depend on timing
//   pnpm test --only duplicate-submit      one check
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { checks } from '../src/checks/index.ts'
import { run } from '../src/engine/runner.ts'
import { shopConfig } from '../fixtures/shop/config.ts'
import { proofPath, root, sourceHash } from './lib.mjs'

const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1] }
const repeat = Number(arg('--repeat') ?? 1)
const only = arg('--only')
const selected = checks.filter(c => !only || only.split(',').includes(c.name))
if (!selected.length) { console.error(`No check is named ${only}.`); process.exit(2) }

// Each fixture runs as its own process, so the checks meet a real socket and a separate event loop.
async function startFixture(name) {
  const child = spawn(process.execPath, [join(root, 'fixtures', name, 'main.ts')], { stdio: ['ignore', 'pipe', 'inherit'] })
  const [line] = await once(child.stdout, 'data')
  return { url: String(line).trim(), stop: () => child.kill() }
}

const verdicts = {}
for (const [side, fixture] of [['broken', 'shop-broken'], ['fixed', 'shop-fixed']]) {
  const shop = await startFixture(fixture)
  try {
    for (let i = 0; i < repeat; i++) {
      const result = await run(shopConfig(shop.url), { checks: selected })
      for (const c of result.checks) ((verdicts[c.name] ??= { pack: c.pack, broken: [], fixed: [] })[side]).push(c.verdict)
    }
  } finally { shop.stop() }
}

// The verdict of a column is the one every run agreed on. Runs that disagree show as "mixed".
const agreed = list => list.every(v => v === list[0]) ? list[0] : 'mixed'
let previous = {}
try { previous = JSON.parse(readFileSync(proofPath, 'utf8')) } catch {}
const hash = sourceHash()
const proof = { source: hash, at: new Date().toISOString(), checks: previous.source === hash ? previous.checks : {} }

let unproven = 0
console.log(`${'check'.padEnd(28)}${'broken'.padEnd(10)}${'fixed'.padEnd(10)}proven   (${repeat} ${repeat === 1 ? 'run' : 'runs'} on each fixture)`)
for (const [name, v] of Object.entries(verdicts)) {
  const broken = agreed(v.broken), fixed = agreed(v.fixed)
  const proven = broken === 'fail' && fixed === 'pass'
  if (!proven) unproven++
  proof.checks[name] = { pack: v.pack, broken, fixed, runs: Math.max(repeat, previous.source === hash && proven ? previous.checks?.[name]?.runs ?? 0 : 0) }
  console.log(`${name.padEnd(28)}${broken.padEnd(10)}${fixed.padEnd(10)}${proven ? 'yes' : 'NO'}`)
  if (broken === 'mixed') console.log(`  broken runs: ${v.broken.join(' ')}`)
  if (fixed === 'mixed') console.log(`  fixed runs: ${v.fixed.join(' ')}`)
}
mkdirSync(dirname(proofPath), { recursive: true })
writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n')
process.exit(unproven ? 1 : 0)
