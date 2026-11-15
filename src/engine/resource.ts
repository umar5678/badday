// What several checks need from a resource: create requests, the id of a record, and reads of the list.
import type { Ctx, Exchange, ListSpec, Req, Resource } from './types.ts'

const ITEM_FIELDS = ['data', 'items', 'results']
const CURSOR_FIELDS = ['nextCursor', 'next_cursor', 'next']
const MAX_PAGES = 200
const BATCH = 20

let counter = 0

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
export const cap = (text: string) => text[0].toUpperCase() + text.slice(1)
/** The noun with its article: "an order", "a payment". */
export const an = (noun: string) => (/^[aeiou]/i.test(noun) ? 'an ' : 'a ') + noun
export const withId = (path: string, id: string) => path.replace(':id', encodeURIComponent(id))
export const statusOf = (exchange: Exchange): string => String(exchange.response?.status ?? 'no answer')
export const ok = (exchange: Exchange): boolean =>
  !!exchange.response && exchange.response.status >= 200 && exchange.response.status < 300
export const crashed = (exchange: Exchange): boolean => !exchange.response || exchange.response.status >= 500

const WRAPPERS = ['data', 'item', 'result', 'record']
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** A copy of a request body with fields merged into the record. With an envelope, the record sits one level down. */
export function withFields(resource: Resource, body: Record<string, unknown> | undefined, fields: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...body }
  const { envelope } = resource
  if (!envelope) return Object.assign(copy, fields)
  copy[envelope] = { ...(isObject(copy[envelope]) ? copy[envelope] : {}), ...fields }
  return copy
}

/** The record part of a request body. */
const sentRecord = (resource: Resource, body: unknown): Record<string, unknown> | null => {
  const root = resource.envelope && isObject(body) ? body[resource.envelope] : body
  return isObject(root) ? root : null
}

/** The fields of the record in a request body of the config, such as the update body. */
export const recordFields = (resource: Resource, body: unknown): Record<string, unknown> => sentRecord(resource, body) ?? {}

/** A create request whose marker field holds a value no other request of this run has. */
export function createReq(ctx: Ctx, actor: string | null, extra: Partial<Req> = {}): Req {
  const { create, markerField } = ctx.resource
  if (!create) throw new Error(`the ${ctx.resource.name} resource has no create route`)
  const body = markerField ? withFields(ctx.resource, create.body, { [markerField]: ctx.marker + '-' + (++counter) }) : { ...create.body }
  return { actor, method: create.method, path: create.path, body, ...extra }
}

/** The name of the idempotency key of a resource, for a sentence: "Idempotency-Key header" or "request_id field". */
export const keyName = (resource: Resource) =>
  resource.idempotencyHeader ? `${resource.idempotencyHeader} header` : `${resource.idempotencyField} field`

/** A copy of a request that carries an idempotency key, in the header or the body field the config names. */
export function keyed<T extends Partial<Req>>(resource: Resource, req: T, key: string): T {
  if (resource.idempotencyHeader) return { ...req, headers: { ...req.headers, [resource.idempotencyHeader]: key } }
  return { ...req, body: withFields(resource, req.body as Record<string, unknown> | undefined, { [resource.idempotencyField!]: key }) }
}

/**
 * The record inside a response body. Many backends wrap it, as { "data": {...} } or { "article": {...} }.
 * Null if the body holds no object with the id field.
 */
export function recordOf(ctx: Ctx, doc: unknown): Record<string, unknown> | null {
  if (!isObject(doc)) return null
  const { idField, envelope, singular, name } = ctx.resource
  const holdsId = (value: unknown): value is Record<string, unknown> =>
    isObject(value) && (typeof value[idField] === 'string' || typeof value[idField] === 'number')
  if (envelope && holdsId(doc[envelope])) return doc[envelope]
  if (holdsId(doc)) return doc
  for (const key of [...WRAPPERS, singular, name]) if (holdsId(doc[key])) return doc[key]
  const inner = Object.values(doc).filter(holdsId)
  return inner.length === 1 ? inner[0] : null
}

export function idOf(ctx: Ctx, doc: unknown): string | null {
  const record = recordOf(ctx, doc)
  return record ? String(record[ctx.resource.idField]) : null
}

/**
 * The id of the record a create request made. It reads the response first. Some backends answer a
 * create with a message and no record. If the id field is also the marker field, badday wrote the
 * id itself and reads it from the request.
 */
export function createdId(ctx: Ctx, exchange: Exchange, opts: { lookup?: boolean } = {}): string | null {
  if (!ok(exchange)) return null
  const fromResponse = idOf(ctx, exchange.response!.body)
  if (fromResponse) return fromResponse
  // Some backends answer a create with the bare id, as a JSON string or number.
  const bare = exchange.response!.body
  if (typeof bare === 'number' || (typeof bare === 'string' && /^[\w.~-]{1,100}$/.test(bare) && /json/i.test(exchange.response!.headers['content-type'] ?? ''))) return String(bare)
  const { idField, markerField } = ctx.resource
  const sent = markerField === idField ? sentRecord(ctx.resource, exchange.request.body)?.[idField] : null
  if (typeof sent === 'string' || typeof sent === 'number') return String(sent)
  // The request made something badday cannot name, so it cannot delete it either. The report says so.
  if (!opts.lookup) ctx.unidentified()
  return null
}

/** Finds records by their marker in the list, for a backend whose create response names no record. */
export async function idsByMarker(ctx: Ctx, actor: string, exchanges: Exchange[]): Promise<Map<Exchange, string>> {
  const found = new Map<Exchange, string>()
  const { markerField, list } = ctx.resource
  if (!markerField || !list) return found
  const byMarker = new Map<string, string>()
  for (const [id, row] of await listAll(ctx, actor, { quiet: true })) byMarker.set(String(row[markerField]), id)
  for (const exchange of exchanges) {
    const id = byMarker.get(String(sentRecord(ctx.resource, exchange.request.body)?.[markerField]))
    if (id) found.set(exchange, id)
  }
  return found
}

const noId = (ctx: Ctx, exchange: Exchange) => {
  const { idField, name, envelope } = ctx.resource
  return `Your app answered ${statusOf(exchange)} to a create request, and badday found no "${idField}" field in the answer, so it cannot tell which of the ${name} it made. ` +
    `The answer starts: ${exchange.response!.text.slice(0, 120)}. Name the field that holds the id in idField${envelope ? '' : ', or the field that wraps the record in envelope'}`
}

/** Creates one record and hands it to the runner for cleanup. Throws if the backend refuses, because no check can start without it. */
export async function createOne(ctx: Ctx, actor: string, opts: { note?: string; quiet?: boolean; body?: Record<string, unknown> } = {}) {
  const req = createReq(ctx, actor, { quiet: opts.quiet })
  if (opts.body) req.body = withFields(ctx.resource, req.body as Record<string, unknown>, opts.body)
  const exchange = await ctx.client.send(req)
  if (!exchange.response) throw new Error(`Your app gave no answer to a plain create request as ${actor}, so this check could not start`)
  if (!ok(exchange)) throw new Error(`Your app answered ${statusOf(exchange)} to a plain create request as ${actor}, so this check could not start. Check the create route and its body in the config`)
  const id = createdId(ctx, exchange, { lookup: true }) ?? (await idsByMarker(ctx, actor, [exchange])).get(exchange)
  if (!id) { ctx.unidentified(); throw new Error(noId(ctx, exchange)) }
  ctx.track(actor, id)
  exchange.note = opts.note ?? `${actor} created ${id}`
  return { id, exchange, doc: recordOf(ctx, exchange.response!.body) ?? {} }
}

/** Creates many records, 20 at a time, and keeps them out of the evidence. */
export async function createMany(ctx: Ctx, actor: string, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let done = 0; done < count; done += BATCH) {
    const batch = await ctx.client.burst(Array.from({ length: Math.min(BATCH, count - done) }, () => createReq(ctx, actor, { quiet: true })))
    const refused = batch.find(exchange => !ok(exchange))
    if (refused) {
      const silent = batch.filter(exchange => !exchange.response).length
      throw new Error(silent
        ? `We sent ${batch.length} plain create requests at once, and your app gave no answer to ${silent} of them, so this check could not finish`
        : `Your app answered ${statusOf(refused)} to a plain create request, after ${ids.length} of ${count} records, so this check could not finish`)
    }
    let looked: Map<Exchange, string> | null = null
    for (const exchange of batch) {
      const id = createdId(ctx, exchange, { lookup: true }) ?? (looked ??= await idsByMarker(ctx, actor, batch)).get(exchange)
      if (!id) { ctx.unidentified(); throw new Error(noId(ctx, exchange)) }
      ctx.track(actor, id)
      ids.push(id)
    }
  }
  return ids
}

export function listPath(spec: ListSpec, params: Record<string, string> = {}): string {
  const query = new URLSearchParams(params).toString()
  return spec.path + (query ? (spec.path.includes('?') ? '&' : '?') + query : '')
}

/** The rows and the next cursor of one list response, or null if the response is not a list. */
export function pageOf(exchange: Exchange, spec: ListSpec, name: string): { rows: Record<string, unknown>[]; next: string | null } | null {
  if (!ok(exchange)) return null
  const body = exchange.response!.body as Record<string, unknown>
  const field = spec.items ?? [...ITEM_FIELDS, name].find(f => Array.isArray(body?.[f]))
  const rows = Array.isArray(body) ? body : field ? body?.[field] : null
  if (!Array.isArray(rows)) return null
  const next = Array.isArray(body) ? null : body[spec.nextCursor ?? CURSOR_FIELDS.find(f => body[f]) ?? '']
  return { rows, next: typeof next === 'string' && next ? next : null }
}

/**
 * Steps through a list: by cursor, by page number or by offset, as the config says.
 * `size` is the page size to ask for, if the list takes one.
 */
export function pager(spec: ListSpec, size?: number) {
  let cursor: string | null = null
  let page = 1
  let offset = 0
  let last = ''
  return {
    params(): Record<string, string> {
      const params: Record<string, string> = {}
      if (spec.limitParam && size) params[spec.limitParam] = String(size)
      if (spec.pageParam) params[spec.pageParam] = String(page)
      else if (spec.offsetParam) params[spec.offsetParam] = String(offset)
      else if (cursor) params[spec.cursorParam ?? 'cursor'] = cursor
      return params
    },
    /** Moves to the next page. False when the list has ended. */
    advance(got: { rows: Record<string, unknown>[]; next: string | null }): boolean {
      if (spec.pageParam || spec.offsetParam) {
        // An empty page ends the list. So does the same page twice, from a backend that ignores the parameter.
        const print = JSON.stringify(got.rows[0] ?? null) + got.rows.length
        if (!got.rows.length || print === last) return false
        last = print
        page++
        offset += got.rows.length
        return true
      }
      if (!got.next || got.next === cursor) return false
      cursor = got.next
      return true
    },
  }
}

/** True for a list that pages by page number or offset, which has no cursor to attack. */
export const pagesByNumber = (spec: ListSpec | undefined) => !!(spec?.pageParam || spec?.offsetParam)

/** The row count a list response states for the whole list, such as "total" or "articlesCount". Null if it states none. */
function totalOf(body: unknown): number | null {
  if (!isObject(body)) return null
  for (const holder of [body, body.meta, body.pagination]) {
    if (!isObject(holder)) continue
    for (const [key, value] of Object.entries(holder)) {
      if (typeof value === 'number' && /^(total|count)$|(_total|_count|Total|Count)$|^total_?(items|count|results|records)$/.test(key)) return value
    }
  }
  return null
}

/** Reads every page of a list as one actor. */
export async function walk(ctx: Ctx, actor: string, spec: ListSpec, name: string, opts: { quiet?: boolean; note?: string } = {}): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = []
  let total: number | null = null
  const pages = pager(spec, spec.maxLimit ?? 100)
  for (let i = 0; i < MAX_PAGES; i++) {
    const path = listPath(spec, pages.params())
    const exchange = await ctx.client.send({ actor, method: 'GET', path, quiet: opts.quiet, note: opts.note })
    if (!ok(exchange)) throw new Error(`GET ${path} answered ${statusOf(exchange)}, so badday could not read the ${name}`)
    const page = pageOf(exchange, spec, name)
    if (!page) throw new Error(`badday could not find the ${name} in the response of GET ${spec.path}. Name the field in list.items`)
    all.push(...page.rows)
    total ??= totalOf(exchange.response!.body)
    if (!pages.advance(page)) break
  }
  // A list that says it holds more rows than badday read has paging the config does not describe.
  if (total !== null && total > all.length) {
    throw new Error(`GET ${spec.path} says it holds ${total} ${name}, and badday could read only ${all.length} of them. The list pages in a way the config does not describe. Name list.pageParam or list.offsetParam, and list.limitParam`)
  }
  return all
}

/** Every record of the resource that one actor can list, by id. */
export async function listAll(ctx: Ctx, actor: string, opts: { quiet?: boolean; note?: string } = {}): Promise<Map<string, Record<string, unknown>>> {
  const spec = ctx.resource.list
  if (!spec) throw new Error(`the ${ctx.resource.name} resource has no list route`)
  const found = new Map<string, Record<string, unknown>>()
  for (const row of await walk(ctx, actor, spec, ctx.resource.name, opts)) {
    const id = idOf(ctx, row)
    if (id) found.set(id, row)
  }
  return found
}

/** The list before a check starts, or null if the resource has no list route. */
export const snapshot = (ctx: Ctx, actor: string) =>
  ctx.resource.list ? listAll(ctx, actor, { quiet: true }) : Promise.resolve(null)

/** The records in `after` that this check created: not in `before`, and stamped with the marker if the config names a field for it. */
export function createdBy(ctx: Ctx, before: Map<string, unknown>, after: Map<string, Record<string, unknown>>): string[] {
  const { markerField } = ctx.resource
  return [...after].filter(([id, row]) =>
    !before.has(id) && (!markerField || String(row[markerField] ?? '').startsWith(ctx.marker + '-'))).map(([id]) => id)
}

/**
 * The ids of the records a check created, and it hands them to the runner for cleanup.
 * The list is the truth, because a backend can create 20 records and name one of them in
 * its responses. With no list route, the ids in the responses are all badday has.
 */
export async function newRecords(ctx: Ctx, actor: string, before: Map<string, unknown> | null, returned: Iterable<string | null>): Promise<string[]> {
  const named = [...new Set(returned)].filter((id): id is string => !!id)
  const created = before ? createdBy(ctx, before, await listAll(ctx, actor, { note: 'the count after' })) : named
  for (const id of new Set([...created, ...named])) ctx.track(actor, id)
  return created
}

/**
 * A real cursor for the second page of the list. It creates 3 records and asks for a page of 2.
 * Returns null if the list gives no cursor, which a check reports as "not tested".
 */
export async function realCursor(ctx: Ctx, actor: string): Promise<{ cursor: string; ids: string[] } | null> {
  const spec = ctx.resource.list!
  const ids = await createMany(ctx, actor, 3)
  const exchange = await ctx.client.send({ actor, method: 'GET', path: listPath(spec, spec.limitParam ? { [spec.limitParam]: '2' } : {}), note: `${actor} reads the first page, to get a real cursor` })
  const cursor = pageOf(exchange, spec, ctx.resource.name)?.next
  return cursor ? { cursor, ids } : null
}

export const NO_CURSOR = 'The first page of your list came with no cursor for a second page, so badday has no real cursor to work with. Name list.limitParam in the config, so badday can ask for a small page.'

export function needsList(resource: Resource): string | null {
  if (!resource.list) return `Your config gives the ${resource.name} resource no list route. Add one and this check runs.`
  return null
}

/** The reason a check that creates records and reads the list cannot run, or null. */
export function needsCreateAndList(resource: Resource): string | null {
  if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  return needsList(resource)
}

/** The reason a check that attacks a cursor cannot run, or null. */
export function needsCursor(resource: Resource): string | null {
  const reason = needsCreateAndList(resource)
  if (reason) return reason
  if (pagesByNumber(resource.list)) return `Your ${resource.name} list pages by ${resource.list!.pageParam ? 'page number' : 'offset'}, so it has no cursor to attack.`
  return null
}

/** The reason a replay check cannot run, or null. */
export function needsKeyedCreate(resource: Resource): string | null {
  if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  if (!resource.idempotencyHeader && !resource.idempotencyField) {
    return `Your config names no idempotency key for ${resource.name}. If your create route takes one, add idempotencyHeader, such as "Idempotency-Key", or idempotencyField for a key in the body, and this check runs.`
  }
  return null
}
