// Tests the two things the HTTP client must get right for the timing checks to mean anything:
// a burst uses exactly one connection per request and writes them together, and a cut
// connection is closed on the wire.
import http from 'node:http'
import assert from 'node:assert/strict'
import { Client } from '../src/engine/client.ts'
import { buildModel } from '../src/engine/config.ts'

let connections = 0
const arrivals = []
const dropped = []
const server = http.createServer((req, res) => {
  arrivals.push(performance.now())
  req.resume()
  res.on('close', () => { if (!res.writableEnded) dropped.push(req.url) })
  setTimeout(() => res.end('{}'), req.url === '/slow' ? 300 : 20)
})
server.on('connection', () => { connections++ })
await new Promise(r => server.listen(0, '127.0.0.1', r))
const model = buildModel({ baseUrl: 'http://127.0.0.1:' + server.address().port, actors: { a: { headers: {} } }, resources: [] })

const client = new Client(model)
const burst = await client.burst(Array.from({ length: 20 }, () => ({ method: 'POST', path: '/fast', body: {} })))
assert.equal(burst.filter(x => x.response?.status === 200).length, 20, 'every request of the burst gets an answer')
assert.equal(connections, 20, 'a burst of 20 uses 20 connections, got ' + connections)
const spread = Math.max(...arrivals) - Math.min(...arrivals)
assert.ok(spread < 15, `the 20 requests arrive within 15 ms, got ${spread.toFixed(1)} ms`)

const cut = await client.send({ method: 'POST', path: '/slow', body: {}, abortAfterMs: 100 })
assert.equal(cut.response, null, 'a cut request has no response')
await new Promise(r => setTimeout(r, 350))
assert.deepEqual(dropped, ['/slow'], 'the server sees the connection close before it answers')
assert.equal(connections, 21)

server.close()
console.log(`client ok: 20 requests on 20 connections, arrived within ${spread.toFixed(1)} ms; the cut connection closed on the wire`)
