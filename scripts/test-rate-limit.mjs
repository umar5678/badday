// Proves that a rate limiter never earns a pass. The fixed shop sits behind a proxy that answers
// 429 to every request with no credentials. no-credentials passes on the bare shop, and must turn
// into a warning behind the proxy, because a 429 is not a refusal.
import http from 'node:http'
import assert from 'node:assert/strict'
import { checks } from '../src/checks/index.ts'
import { run } from '../src/engine/runner.ts'
import { startShop } from '../fixtures/shop/server.ts'
import { shopConfig } from '../fixtures/shop/config.ts'

const shop = await startShop()
const upstream = new URL(shop.url)
const proxy = http.createServer((req, res) => {
  if (!req.headers.authorization) { req.resume(); res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":"too many requests"}'); return }
  const out = http.request({ host: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers: req.headers }, answer => {
    res.writeHead(answer.statusCode, answer.headers)
    answer.pipe(res)
  })
  req.pipe(out)
})
await new Promise(r => proxy.listen(0, '127.0.0.1', r))
const limited = 'http://127.0.0.1:' + proxy.address().port

const only = ['no-credentials']
const verdict = async url => (await run(shopConfig(url), { checks, only })).checks[0]
const bare = await verdict(shop.url)
const behind = await verdict(limited)

proxy.close()
await shop.close()
assert.equal(bare.verdict, 'pass', 'no-credentials passes on the fixed shop')
assert.equal(behind.verdict, 'warning', 'no-credentials warns when every refusal is a 429, got ' + behind.verdict)
assert.match(behind.summary, /429/)
console.log('rate limit ok: no-credentials passes on the fixed shop and warns behind a limiter that answers 429')
