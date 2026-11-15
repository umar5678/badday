// Runs every check on both fixtures and writes .badday/proof.json.
// A check is proven when it fails on shop-broken and passes on shop-fixed, in every run.
// After that, every check runs on the same two shops in the "wrapped" dialect: wrapped bodies, pages by
// number, the key in a body field. The proof there is the same, except for the checks in WRAPPED_EXPECTS.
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
async function startFixture(name, dialect = 'flat') {
  const child = spawn(process.execPath, [join(root, 'fixtures', name, 'main.ts')], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, SHOP_DIALECT: dialect } })
  const [line] = await once(child.stdout, 'data')
  return { url: String(line).trim(), stop: () => child.kill() }
}

// What the wrapped dialect changes. A list that pages by number has no cursor, so the three cursor
// checks cannot run. Pages that shift under writes are how such a list works, so that check warns.
const WRAPPED_EXPECTS = {
  'cursor-garbage': ['not-configured', 'not-configured'],
  'cursor-truncated': ['not-configured', 'not-configured'],
  'cursor-cross-user': ['not-configured', 'not-configured'],
  'list-walk-under-writes': ['warning', 'pass'],
}

async function runBoth(dialect) {
  const verdicts = {}
  for (const [side, fixture] of [['broken', 'shop-broken'], ['fixed', 'shop-fixed']]) {
    const shop = await startFixture(fixture, dialect)
    try {
      for (let i = 0; i < repeat; i++) {
        const result = await run(shopConfig(shop.url, dialect), { checks: selected })
        if (result.records.unidentified) throw new Error(`${result.records.unidentified} creates on ${fixture} (${dialect}) named no record`)
        for (const c of result.checks) ((verdicts[c.name] ??= { pack: c.pack, broken: [], fixed: [] })[side]).push(c.verdict)
      }
    } finally { shop.stop() }
  }
  return verdicts
}
// A config option that tells badday a route is public must switch off exactly the checks it covers.
// With public reads, the broken shop passes no-credentials, because its only open routes are the reads.
async function runPublicReads() {
  const want = {
    'cross-user-read': ['not-configured', 'not-configured'], 'cross-user-list': ['not-configured', 'not-configured'],
    'cursor-cross-user': ['not-configured', 'not-configured'], 'no-credentials': ['pass', 'pass'], 'garbage-token': ['fail', 'pass'],
    'cross-user-update': ['fail', 'pass'],
  }
  const got = {}
  for (const [i, fixture] of ['shop-broken', 'shop-fixed'].entries()) {
    const shop = await startFixture(fixture)
    try {
      const config = shopConfig(shop.url)
      config.resources[0].public = ['list', 'get']
      const result = await run(config, { checks: checks.filter(c => want[c.name]) })
      for (const c of result.checks) (got[c.name] ??= [])[i] = c.verdict
    } finally { shop.stop() }
  }
  const wrong = Object.keys(want).filter(name => String(got[name]) !== String(want[name]))
  for (const name of wrong) console.log(`public reads: ${name} gave ${got[name]}, expected ${want[name]}`)
  return wrong.length
}

const verdicts = await runBoth('flat')
const wrappedVerdicts = await runBoth('wrapped')

// The verdict of a column is the one every run agreed on. Runs that disagree show as "mixed".
const agreed = list => list.every(v => v === list[0]) ? list[0] : 'mixed'
let previous = {}
try { previous = JSON.parse(readFileSync(proofPath, 'utf8')) } catch {}
const hash = sourceHash()
const proof = { source: hash, at: new Date().toISOString(), checks: previous.source === hash ? previous.checks : {}, wrapped: previous.source === hash ? previous.wrapped ?? {} : {} }

let unproven = only ? 0 : await runPublicReads()
if (!only) console.log(unproven ? '' : 'public reads option: 6 of 6 checks as expected\n')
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

console.log(`\n${'wrapped dialect'.padEnd(28)}${'broken'.padEnd(16)}${'fixed'.padEnd(16)}as expected`)
for (const [name, v] of Object.entries(wrappedVerdicts)) {
  const broken = agreed(v.broken), fixed = agreed(v.fixed)
  const [wantBroken, wantFixed] = WRAPPED_EXPECTS[name] ?? ['fail', 'pass']
  const good = broken === wantBroken && fixed === wantFixed
  if (!good) unproven++
  proof.wrapped[name] = { broken, fixed, expected: good }
  if (!good || WRAPPED_EXPECTS[name]) console.log(`${name.padEnd(28)}${broken.padEnd(16)}${fixed.padEnd(16)}${good ? 'yes' : `NO, expected ${wantBroken} and ${wantFixed}`}`)
}
const wrappedGood = Object.values(proof.wrapped).filter(p => p.expected).length
console.log(`${wrappedGood} of ${Object.keys(proof.wrapped).length} checks as expected. Rows that are fail and pass are not printed.`)
mkdirSync(dirname(proofPath), { recursive: true })
writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n')
process.exit(unproven ? 1 : 0)
