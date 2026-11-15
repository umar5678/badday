// A small shop backend with orders, refunds and a payment webhook. It keeps its data in memory.
// Each defect below is a real production bug. shop-broken turns all of them on, shop-fixed none.
//
// The shop speaks two dialects, and neither one is a defect. "flat" is the tidy API of a tutorial.
// "wrapped" is the shape many real backends have: bodies wrapped as { "order": {...} }, lists that
// page by number with page and per_page, and the idempotency key in the request_id field of the body.
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { openapi } from './openapi.ts'

export const DEFECTS = [
  'idempotency-race',            // looks the key up, does the slow insert, and only then stores the key
  'idempotency-ttl',             // forgets a key after half a second
  'idempotency-no-fingerprint',  // a used key with a new body returns the old response
  'idempotency-global-keys',     // one key store for every user and every route
  'abandoned-forgets-key',       // the client hangs up, the insert lands, the key is never stored
  'no-keyless-dedupe',           // two identical orders with no key, moments apart, are two orders
  'no-auth-on-read',             // a GET with no credentials runs as a guest
  'any-token',                   // an unknown token runs as a guest
  'no-owner-check-read',
  'no-owner-check-update',
  'no-owner-check-delete',
  'no-owner-check-list',
  'mass-assignment',             // the request body can set userId, total and status
  'cursor-crash',                // a bad cursor throws
  'cursor-trusts-user',          // the cursor names the user, and the list believes it
  'no-limit-cap',
  'limit-crash',                 // limit=-1 or limit=abc throws
  'offset-pagination',           // newest first, by offset, so new rows shift every page
  'no-body-limit',
  'json-crash',                  // broken JSON throws
  'stack-traces',                // a 500 carries the stack
  'webhook-no-dedupe',
  'webhook-dedupe-race',
  'webhook-no-verify',           // a wrong signature is accepted
  'webhook-missing-signature-ok',
  'webhook-no-tolerance',        // an old timestamp is accepted
  'webhook-unknown-crash',       // an unknown event type throws
] as const
export type Defect = (typeof DEFECTS)[number]

export type Dialect = 'flat' | 'wrapped'

export const WEBHOOK_SECRET = 'whsec_test'
export const TOKENS: Record<string, string> = { 'alice-token': 'usr_alice', 'bob-token': 'usr_bob' }

const UNIT_PRICE = 1200
const BODY_LIMIT = 100_000
const PAGE_DEFAULT = 20
const PAGE_MAX = 100
const DB_MS = 5
const SLOW_MS = 300
const TOLERANCE_S = 300
const DEDUPE_MS = 2000

type Doc = Record<string, unknown> & { id: string; userId: string }
interface Row { seq: number; doc: Doc }
interface Reply { status: number; body: unknown }
interface KeyEntry { fingerprint: string; reply: Promise<Reply> }

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const newId = (prefix: string) => prefix + '_' + randomBytes(6).toString('hex')

export function createShop(defectList: Iterable<Defect> = [], dialect: Dialect = 'flat'): http.Server {
  const defects = new Set<string>(defectList)
  const has = (d: Defect) => defects.has(d)
  const wrapped = dialect === 'wrapped'
  const one = (table: string) => table.slice(0, -1)
  /** A record as the dialect sends it. */
  const wrap = (table: string, doc: Doc): unknown => wrapped ? { [one(table)]: doc } : doc
  /** The fields of a record in a request body. */
  const fieldsOf = (table: string, body: Record<string, unknown>): Record<string, unknown> => {
    if (!wrapped) return body
    const inner = body[one(table)]
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) throw new HttpError(400, `the body must hold the ${one(table)} as { "${one(table)}": { ... } }`)
    return inner as Record<string, unknown>
  }
  const keyOf = (req: IncomingMessage, fields: Record<string, unknown>): string | undefined =>
    wrapped ? (typeof fields.request_id === 'string' ? fields.request_id : undefined) : req.headers['idempotency-key'] as string | undefined

  let seq = 0
  const tables: Record<string, Map<string, Row>> = { orders: new Map(), refunds: new Map(), payments: new Map() }
  const keys = new Map<string, KeyEntry>()
  const seenEvents = new Set<string>()
  const recent = new Map<string, { at: number; reply: Promise<Reply> }>()

  const insert = (table: string, doc: Doc) => { tables[table].set(doc.id, { seq: ++seq, doc }); return doc }

  function auth(req: IncomingMessage): string {
    const header = req.headers.authorization
    if (!header) {
      if (has('no-auth-on-read') && req.method === 'GET') return 'usr_guest'
      throw new HttpError(401, 'credentials are missing')
    }
    const user = TOKENS[header.replace(/^Bearer /, '')]
    if (user) return user
    if (has('any-token')) return 'usr_guest'
    throw new HttpError(401, 'the token is not valid')
  }

  function readBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size <= BODY_LIMIT || has('no-body-limit')) chunks.push(chunk)
        // Past the limit the shop keeps nothing. It still reads to the end before it answers,
        // because a server that closes on a client in mid-send can lose its own 413.
        else chunks.length = 0
      })
      req.on('end', () => {
        if (size > BODY_LIMIT && !has('no-body-limit')) reject(new HttpError(413, 'the body is larger than 100 kB'))
        else resolve(Buffer.concat(chunks))
      })
      req.on('error', reject)
    })
  }

  function parseJson(raw: Buffer): Record<string, unknown> {
    if (has('json-crash')) return JSON.parse(raw.toString())
    try {
      const value = JSON.parse(raw.toString())
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {}
    throw new HttpError(400, 'the body is not a JSON object')
  }

  async function idempotent(key: string | undefined, req: IncomingMessage, user: string, action: string, body: unknown, make: () => Promise<Reply>): Promise<Reply> {
    if (!key) return make()
    const scope = has('idempotency-global-keys') ? key : user + '|' + action + '|' + key
    const fingerprint = JSON.stringify(body)
    const hit = keys.get(scope)
    if (hit) {
      if (hit.fingerprint !== fingerprint && !has('idempotency-no-fingerprint')) {
        throw new HttpError(422, 'this idempotency key was used with a different body')
      }
      return hit.reply
    }
    const forget = () => { if (has('idempotency-ttl')) setTimeout(() => keys.delete(scope), 500).unref() }
    if (has('idempotency-race')) {
      const reply = await make()
      if (has('abandoned-forgets-key') && req.socket.destroyed) return reply
      keys.set(scope, { fingerprint, reply: Promise.resolve(reply) })
      forget()
      return reply
    }
    const reply = make()
    keys.set(scope, { fingerprint, reply })
    reply.catch(() => keys.delete(scope))
    forget()
    return reply
  }

  function orderFrom(user: string, body: Record<string, unknown>): Doc {
    const { item, qty } = body
    if (typeof item !== 'string' || !item) throw new HttpError(400, 'item must be a string')
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 100) throw new HttpError(400, 'qty must be a whole number from 1 to 100')
    const doc: Doc = {
      id: newId('ord'), userId: user, item, qty, total: qty * UNIT_PRICE, status: 'pending',
      note: typeof body.note === 'string' ? body.note : '', createdAt: new Date().toISOString(),
    }
    return has('mass-assignment') ? { ...doc, ...body, id: doc.id } as Doc : doc
  }

  function refundFrom(user: string, body: Record<string, unknown>): Doc {
    if (typeof body.orderId !== 'string') throw new HttpError(400, 'orderId must be a string')
    return { id: newId('ref'), userId: user, orderId: body.orderId, note: typeof body.note === 'string' ? body.note : '', createdAt: new Date().toISOString() }
  }

  async function create(user: string, table: string, req: IncomingMessage): Promise<Reply> {
    const body = fieldsOf(table, parseJson(await readBody(req)))
    const key = keyOf(req, body)
    const doc = table === 'orders' ? orderFrom(user, body) : refundFrom(user, body)
    const make = async (): Promise<Reply> => {
      await sleep(body.item === 'slow-pizza' ? SLOW_MS : DB_MS)
      return { status: 201, body: wrap(table, insert(table, doc)) }
    }
    if (key || has('no-keyless-dedupe')) return idempotent(key, req, user, 'create ' + table, body, make)
    // No key came. The same body from the same user within 2 seconds is a retry, not a second order.
    const print = user + '|' + table + '|' + JSON.stringify(body)
    const twin = recent.get(print)
    if (twin && Date.now() - twin.at < DEDUPE_MS) return { ...(await twin.reply), status: 200 }
    const reply = make()
    recent.set(print, { at: Date.now(), reply })
    return reply
  }

  function owned(user: string, table: string, id: string, skipOwnerCheck: boolean): Row {
    const row = tables[table].get(id)
    if (!row || (row.doc.userId !== user && !skipOwnerCheck)) throw new HttpError(404, 'not found')
    return row
  }

  async function update(user: string, id: string, req: IncomingMessage): Promise<Reply> {
    const body = fieldsOf('orders', parseJson(await readBody(req)))
    return idempotent(keyOf(req, body), req, user, 'update orders', body, async () => ({ status: 200, body: wrap('orders', applyUpdate(user, id, body)) }))
  }

  function applyUpdate(user: string, id: string, body: Record<string, unknown>): Doc {
    const { doc } = owned(user, 'orders', id, has('no-owner-check-update'))
    if (has('mass-assignment')) Object.assign(doc, body, { id: doc.id })
    else {
      if (typeof body.item === 'string' && body.item) doc.item = body.item
      if (typeof body.note === 'string') doc.note = body.note
      if (body.qty !== undefined) {
        if (typeof body.qty !== 'number' || !Number.isInteger(body.qty) || body.qty < 1 || body.qty > 100) throw new HttpError(400, 'qty must be a whole number from 1 to 100')
        doc.qty = body.qty
        doc.total = body.qty * UNIT_PRICE
      }
    }
    return doc
  }

  function list(user: string, table: string, query: URLSearchParams): Reply {
    let limit = PAGE_DEFAULT
    const rawLimit = query.get(wrapped ? 'per_page' : 'limit')
    if (rawLimit !== null) {
      limit = Number(rawLimit)
      if (has('limit-crash')) new Array(limit)
      else if (!Number.isInteger(limit) || limit < 1) throw new HttpError(400, 'limit must be a whole number above 0')
      if (!has('no-limit-cap')) limit = Math.min(limit, PAGE_MAX)
    }

    if (wrapped) {
      let page = 1
      const rawPage = query.get('page')
      if (rawPage !== null) {
        page = Number(rawPage)
        if (!Number.isInteger(page) || page < 1) throw new HttpError(400, 'page must be a whole number above 0')
      }
      let rows = [...tables[table].values()]
      if (!(has('no-owner-check-list') && table === 'orders')) rows = rows.filter(r => r.doc.userId === user)
      // Oldest first, so a new record lands on the last page. The defect shows the newest first, and every page shifts.
      rows.sort((a, b) => has('offset-pagination') ? b.seq - a.seq : a.seq - b.seq)
      const start = (page - 1) * limit
      return { status: 200, body: { [table]: rows.slice(start, start + limit).map(r => r.doc), total: rows.length } }
    }

    let cursor: { after?: number; off?: number; u?: string } = {}
    const rawCursor = query.get('cursor')
    if (rawCursor !== null) {
      if (has('cursor-crash')) cursor = JSON.parse(Buffer.from(rawCursor, 'base64url').toString())
      else {
        try { cursor = JSON.parse(Buffer.from(rawCursor, 'base64url').toString()) } catch { throw new HttpError(400, 'the cursor is not valid') }
        const position = has('offset-pagination') ? cursor?.off : cursor?.after
        if (!Number.isInteger(position)) throw new HttpError(400, 'the cursor is not valid')
      }
    }

    const reader = has('cursor-trusts-user') && cursor.u ? cursor.u : user
    let rows = [...tables[table].values()]
    if (!(has('no-owner-check-list') && table === 'orders')) rows = rows.filter(r => r.doc.userId === reader)
    const encode = (c: object) => Buffer.from(JSON.stringify(has('cursor-trusts-user') ? { ...c, u: reader } : c)).toString('base64url')

    if (has('offset-pagination')) {
      rows.sort((a, b) => b.seq - a.seq)
      const off = cursor.off ?? 0
      const page = rows.slice(off, off + limit)
      return { status: 200, body: { data: page.map(r => r.doc), nextCursor: off + limit < rows.length ? encode({ off: off + limit }) : null } }
    }
    rows = rows.filter(r => r.seq > (cursor.after ?? 0)).sort((a, b) => a.seq - b.seq)
    const page = rows.slice(0, limit)
    return { status: 200, body: { data: page.map(r => r.doc), nextCursor: rows.length > limit ? encode({ after: page[page.length - 1].seq }) : null } }
  }

  function verify(header: string | undefined, raw: Buffer) {
    if (!header) {
      if (has('webhook-missing-signature-ok')) return
      throw new HttpError(401, 'the signature is missing')
    }
    const parts = Object.fromEntries(header.split(',').map(p => p.split('=') as [string, string]))
    const expected = createHmac('sha256', WEBHOOK_SECRET).update(parts.t + '.' + raw.toString()).digest('hex')
    const given = Buffer.from(parts.v1 ?? '')
    const match = given.length === expected.length && timingSafeEqual(given, Buffer.from(expected))
    if (!match && !has('webhook-no-verify')) throw new HttpError(401, 'the signature does not match')
    const age = Math.abs(Date.now() / 1000 - Number(parts.t))
    if (!(age <= TOLERANCE_S) && !has('webhook-no-tolerance')) throw new HttpError(401, 'the timestamp is too old')
  }

  const handlers: Record<string, (event: Record<string, any>) => Promise<void>> = {
    'payment.succeeded': async event => {
      const id = String(event.id)
      if (!has('webhook-no-dedupe')) {
        if (seenEvents.has(id)) return
        if (!has('webhook-dedupe-race')) seenEvents.add(id)
      }
      await sleep(DB_MS)
      const row = tables.orders.get(String(event.data?.orderId))
      if (row) {
        row.doc.status = 'paid'
        insert('payments', { id: newId('pay'), userId: row.doc.userId, orderId: row.doc.id, eventId: id, amount: row.doc.total })
      }
      seenEvents.add(id)
    },
  }

  async function webhook(req: IncomingMessage): Promise<Reply> {
    const raw = await readBody(req)
    verify(req.headers['stripe-signature'] as string | undefined, raw)
    const event = parseJson(raw)
    const handler = handlers[String(event.type)]
    if (!handler && !has('webhook-unknown-crash')) return { status: 200, body: { received: true, ignored: true } }
    await handler(event)
    return { status: 200, body: { received: true } }
  }

  async function route(req: IncomingMessage): Promise<Reply> {
    const url = new URL(req.url ?? '/', 'http://shop')
    const method = req.method ?? 'GET'
    if (url.pathname === '/') return { status: 200, body: { name: 'badday demo shop' } }
    if (url.pathname === '/openapi.json') return { status: 200, body: openapi }
    if (url.pathname === '/webhooks/payment') {
      if (method !== 'POST') throw new HttpError(405, 'method not allowed')
      return webhook(req)
    }
    const match = url.pathname.match(/^\/(orders|refunds|payments)(?:\/([^/]+))?$/)
    if (!match) throw new HttpError(404, 'not found')
    const [, table, id] = match
    const user = auth(req)
    if (!id) {
      if (method === 'GET') return list(user, table, url.searchParams)
      if (method === 'POST' && table !== 'payments') return create(user, table, req)
    } else {
      if (method === 'GET') return { status: 200, body: wrap(table, owned(user, table, id, has('no-owner-check-read')).doc) }
      if (method === 'PATCH' && table === 'orders') return update(user, id, req)
      if (method === 'DELETE' && table === 'orders') {
        owned(user, table, id, has('no-owner-check-delete'))
        tables[table].delete(id)
        return { status: 204, body: null }
      }
    }
    throw new HttpError(405, 'method not allowed')
  }

  function send(res: ServerResponse, reply: Reply, close = false) {
    const text = reply.body === null ? '' : JSON.stringify(reply.body)
    const headers: Record<string, string> = { 'Content-Length': String(Buffer.byteLength(text)) }
    if (text) headers['Content-Type'] = 'application/json'
    if (close) headers.Connection = 'close'
    res.writeHead(reply.status, headers).end(text)
  }

  return http.createServer((req, res) => {
    route(req).then(
      reply => send(res, reply),
      (err: Error) => {
        if (err instanceof HttpError) return send(res, { status: err.status, body: { error: err.message } }, err.status === 413)
        send(res, { status: 500, body: has('stack-traces') ? { error: err.message, stack: err.stack } : { error: 'internal error' } })
      },
    )
  })
}

export interface RunningShop { url: string; close(): Promise<void> }

export function startShop(defects: Iterable<Defect> = [], port = 0, dialect: Dialect = 'flat'): Promise<RunningShop> {
  const server = createShop(defects, dialect)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const { port: bound } = server.address() as AddressInfo
      resolve({
        url: 'http://127.0.0.1:' + bound,
        close: () => new Promise(done => { server.closeAllConnections(); server.close(() => done()) }),
      })
    })
  })
}
