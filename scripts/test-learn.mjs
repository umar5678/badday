// Proves `badday record`. A scripted session uses the fixed shop through the recording proxy as two
// users, the way a frontend would. badday then writes a config from what it saw, probes it, and runs
// every check with that config on both shops. Nobody describes the shop by hand.
//   node scripts/test-learn.mjs
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { once } from 'node:events'
import { checks } from '../src/checks/index.ts'
import { run } from '../src/engine/runner.ts'
import { validateConfig } from '../src/engine/schema.ts'
import { learn } from '../src/learn/infer.ts'
import { probe } from '../src/learn/probe.ts'
import { readHar, startRecorder } from '../src/learn/record.ts'
import { shopConfig } from '../fixtures/shop/config.ts'
import { root } from './lib.mjs'

async function startFixture(name, dialect) {
  const child = spawn(process.execPath, [join(root, 'fixtures', name, 'main.ts')], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, SHOP_DIALECT: dialect } })
  const [line] = await once(child.stdout, 'data')
  return { url: String(line).trim(), stop: () => child.kill() }
}

/** What a frontend sends while one user creates, lists, opens, changes and deletes an order. */
async function useShop(base, token, dialect) {
  const wrapped = dialect === 'wrapped'
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
    return res.status === 204 ? null : res.json()
  }
  const order = (fields, key) => wrapped ? [{ order: { ...fields, request_id: key } }, {}] : [fields, { 'Idempotency-Key': key }]
  const unwrap = doc => wrapped ? doc.order : doc
  const first = unwrap(await call('POST', '/orders', ...order({ item: 'pizza', qty: 1, note: 'ring the bell' }, 'key-' + token + '-1')))
  await call('GET', wrapped ? '/orders?page=1&per_page=20' : '/orders?limit=20')
  await call('GET', '/orders/' + first.id)
  await call('PATCH', '/orders/' + first.id, wrapped ? { order: { qty: 2 } } : { qty: 2 })
  const second = unwrap(await call('POST', '/orders', ...order({ item: 'salad', qty: 1, note: 'no onions' }, 'key-' + token + '-2')))
  await call('DELETE', '/orders/' + second.id)
}

// What a run with the learned config must give, where it differs from fail on broken and pass on fixed.
const EXPECTS = {
  // A recording cannot show how to make a request slow, or if two identical orders are legal.
  'abandoned-retry': ['not-configured', 'not-configured'],
  'retry-in-flight': ['not-configured', 'not-configured'],
  'keyless-duplicate': ['warning', 'pass'],
}
const WRAPPED = {
  'cursor-garbage': ['not-configured', 'not-configured'], 'cursor-truncated': ['not-configured', 'not-configured'],
  'cursor-cross-user': ['not-configured', 'not-configured'], 'list-walk-under-writes': ['warning', 'pass'],
}

let wrong = 0
for (const dialect of ['flat', 'wrapped']) {
  // 1. Record on the fixed shop.
  const shop = await startFixture('shop-fixed', dialect)
  let learned
  try {
    const recorder = await startRecorder(shop.url)
    await useShop(recorder.url, 'alice-token', dialect)
    await fetch(recorder.url + '/__badday/next/bob', { method: 'POST' })
    await useShop(recorder.url, 'bob-token', dialect)
    const seen = await recorder.stop()
    learned = learn(seen, shop.url)
    // The same traffic as two HAR files, the way a browser exports it, must give the same config.
    const har = actor => ({ log: { entries: seen.filter(s => s.actor === actor).map(s => ({
      request: { method: s.method, url: shop.url + s.path + (s.query.length ? '?' + new URLSearchParams(s.query) : ''), headers: Object.entries(s.headers).map(([name, value]) => ({ name, value })), postData: s.body === undefined ? undefined : { mimeType: 'application/json', text: JSON.stringify(s.body) } },
      response: { status: s.status, content: { mimeType: 'application/json', text: s.resBody === undefined ? '' : JSON.stringify(s.resBody) } },
    })) } })
    const fromHar = learn([...readHar(har('alice'), 'alice', shop.url), ...readHar(har('bob'), 'bob', shop.url)], shop.url)
    if (JSON.stringify(fromHar.config) !== JSON.stringify(learned.config)) { wrong++; console.log(`${dialect}: the HAR files gave a different config than the proxy`) }
    const probed = await probe(learned.config)
    learned.open.push(...probed.open)
    learned.notes.push(...probed.notes)
  } finally { shop.stop() }

  // 2. The learned config must describe the shop as the hand-written one does.
  const got = learned.config.resources[0] ?? {}
  const want = shopConfig('http://x', dialect).resources[0]
  const same = (label, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) { wrong++; console.log(`${dialect}: learned ${label} ${JSON.stringify(a)}, the shop has ${JSON.stringify(b)}`) } }
  same('name', got.name, want.name)
  same('envelope', got.envelope, want.envelope)
  same('idField', got.idField, want.idField)
  same('create.path', got.create?.path, want.create.path)
  same('get', got.get, want.get)
  same('list', got.list, { path: want.list.path, limitParam: want.list.limitParam, ...(want.list.pageParam ? { pageParam: want.list.pageParam } : {}) })
  same('update', [got.update?.method, got.update?.path], [want.update.method, want.update.path])
  same('remove', got.remove?.path, want.remove.path)
  same('idempotencyHeader', got.idempotencyHeader, want.idempotencyHeader)
  same('idempotencyField', got.idempotencyField, want.idempotencyField)
  same('markerField', got.markerField, want.markerField)
  same('protectedFields', got.protectedFields, ['userId', 'total'])
  same('problems', validateConfig(learned.config), [])
  same('open questions', learned.open, [])

  // 3. Every check must give with the learned config what it gives with the hand-written one.
  const verdicts = {}
  for (const [i, fixture] of ['shop-broken', 'shop-fixed'].entries()) {
    const target = await startFixture(fixture, dialect)
    try {
      const result = await run({ ...learned.config, baseUrl: target.url }, { checks: checks.filter(c => c.scope !== 'webhook') })
      for (const c of result.checks) (verdicts[c.name] ??= [])[i] = c.verdict
    } finally { target.stop() }
  }
  let good = 0
  for (const [name, pair] of Object.entries(verdicts)) {
    const expected = EXPECTS[name] ?? (dialect === 'wrapped' ? WRAPPED[name] : null) ?? ['fail', 'pass']
    if (String(pair) === String(expected)) good++
    else { wrong++; console.log(`${dialect}: ${name} gave ${pair.join(' and ')}, expected ${expected.join(' and ')}`) }
  }
  console.log(`learned config, ${dialect} dialect: ${good} of ${Object.keys(verdicts).length} checks as expected`)
}
process.exit(wrong ? 1 : 0)
