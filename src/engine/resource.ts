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

/** A create request whose marker field holds a value no other request of this run has. */
export function createReq(ctx: Ctx, actor: string | null, extra: Partial<Req> = {}): Req {
  const { create, markerField } = ctx.resource
  if (!create) throw new Error(`the ${ctx.resource.name} resource has no create route`)
  const body: Record<string, unknown> = { ...create.body }
  if (markerField) body[markerField] = ctx.marker + '-' + (++counter)
  return { actor, method: create.method, path: create.path, body, ...extra }
}

export function idOf(ctx: Ctx, doc: unknown): string | null {
  if (!doc || typeof doc !== 'object') return null
  const id = (doc as Record<string, unknown>)[ctx.resource.idField]
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null
}

/** Creates one record and hands it to the runner for cleanup. Throws if the backend refuses, because no check can start without it. */
export async function createOne(ctx: Ctx, actor: string, opts: { note?: string; quiet?: boolean; body?: Record<string, unknown> } = {}) {
  const req = createReq(ctx, actor, { quiet: opts.quiet })
  if (opts.body) req.body = { ...(req.body as object), ...opts.body }
  const exchange = await ctx.client.send(req)
  const id = ok(exchange) ? idOf(ctx, exchange.response!.body) : null
  if (!id) throw new Error(`Your app answered ${statusOf(exchange)} to a plain create request as ${actor}, so this check could not start. Check the create route and its body in the config`)
  ctx.track(actor, id)
  exchange.note = opts.note ?? `${actor} created ${id}`
  return { id, exchange, doc: exchange.response!.body as Record<string, unknown> }
}

/** Creates many records, 20 at a time, and keeps them out of the evidence. */
export async function createMany(ctx: Ctx, actor: string, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let done = 0; done < count; done += BATCH) {
    const batch = await ctx.client.burst(Array.from({ length: Math.min(BATCH, count - done) }, () => createReq(ctx, actor, { quiet: true })))
    for (const exchange of batch) {
      const id = ok(exchange) ? idOf(ctx, exchange.response!.body) : null
      if (!id) throw new Error(`Your app answered ${statusOf(exchange)} to a plain create request, after ${ids.length} of ${count} records, so this check could not finish`)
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

/** Reads every page of a list as one actor. */
export async function walk(ctx: Ctx, actor: string, spec: ListSpec, name: string, opts: { quiet?: boolean; note?: string } = {}): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = []
  let cursor: string | null = null
  for (let i = 0; i < MAX_PAGES; i++) {
    const params: Record<string, string> = {}
    if (spec.limitParam) params[spec.limitParam] = String(spec.maxLimit ?? 100)
    if (cursor) params[spec.cursorParam ?? 'cursor'] = cursor
    const path = listPath(spec, params)
    const exchange = await ctx.client.send({ actor, method: 'GET', path, quiet: opts.quiet, note: opts.note })
    if (!ok(exchange)) throw new Error(`GET ${path} answered ${statusOf(exchange)}, so badday could not read the ${name}`)
    const page = pageOf(exchange, spec, name)
    if (!page) throw new Error(`badday could not find the ${name} in the response of GET ${spec.path}. Name the field in list.items`)
    all.push(...page.rows)
    if (!page.next || page.next === cursor) break
    cursor = page.next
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

export function needsCursor(resource: Resource): string | null {
  if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  return needsList(resource)
}

/** The reason a replay check cannot run, or null. */
export function needsKeyedCreate(resource: Resource): string | null {
  if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  if (!resource.idempotencyHeader) {
    return `Your config names no idempotency header for ${resource.name}. Add idempotencyHeader, such as "Idempotency-Key", and this check runs.`
  }
  return null
}
