// What several checks need from a resource: a create request, the id of a record, and a full walk of the list.
import type { Ctx, Exchange, Req } from './types.ts'

const ITEM_FIELDS = ['data', 'items', 'results']
const CURSOR_FIELDS = ['nextCursor', 'next_cursor', 'next']
const MAX_PAGES = 200

let counter = 0

/** A create request whose marker field holds a value no other request of this run has. */
export function createReq(ctx: Ctx, actor: string, extra: Partial<Req> = {}): Req {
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

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

export const cap = (text: string) => text[0].toUpperCase() + text.slice(1)

export const ok = (exchange: Exchange): boolean =>
  !!exchange.response && exchange.response.status >= 200 && exchange.response.status < 300

/** Reads every page of the list as one actor. Returns each record by its id. */
export async function listAll(ctx: Ctx, actor: string, opts: { quiet?: boolean; note?: string } = {}): Promise<Map<string, Record<string, unknown>>> {
  const spec = ctx.resource.list
  if (!spec) throw new Error(`the ${ctx.resource.name} resource has no list route`)
  const found = new Map<string, Record<string, unknown>>()
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams()
    if (spec.limitParam) query.set(spec.limitParam, '100')
    if (cursor) query.set(spec.cursorParam ?? 'cursor', cursor)
    const qs = query.toString()
    const path = spec.path + (qs ? (spec.path.includes('?') ? '&' : '?') + qs : '')
    const exchange = await ctx.client.send({ actor, method: 'GET', path, quiet: opts.quiet, note: opts.note })
    if (!ok(exchange)) {
      throw new Error(`GET ${path} answered ${exchange.response?.status ?? exchange.error}, so badday could not count the ${ctx.resource.name}`)
    }
    const body = exchange.response!.body as Record<string, unknown>
    const field = spec.items ?? [...ITEM_FIELDS, ctx.resource.name].find(f => Array.isArray(body?.[f]))
    const rows = Array.isArray(body) ? body : field ? body?.[field] : null
    if (!Array.isArray(rows)) {
      throw new Error(`badday could not find the ${ctx.resource.name} in the response of GET ${spec.path}. Name the field in list.items`)
    }
    for (const row of rows) {
      const id = idOf(ctx, row)
      if (id) found.set(id, row)
    }
    const next = Array.isArray(body) ? null : body[spec.nextCursor ?? CURSOR_FIELDS.find(f => body[f]) ?? '']
    if (typeof next !== 'string' || !next || next === cursor) return found
    cursor = next
  }
  return found
}

/** The records in `after` that this check created: not in `before`, and stamped with the marker if the config names a field for it. */
export function createdBy(ctx: Ctx, before: Map<string, unknown>, after: Map<string, Record<string, unknown>>): string[] {
  const { markerField } = ctx.resource
  return [...after].filter(([id, row]) =>
    !before.has(id) && (!markerField || String(row[markerField] ?? '').startsWith(ctx.marker + '-'))).map(([id]) => id)
}

/** The list before a check starts, or null if the resource has no list route. */
export const snapshot = (ctx: Ctx, actor: string) =>
  ctx.resource.list ? listAll(ctx, actor, { quiet: true }) : Promise.resolve(null)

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

/** The reason a replay check cannot run, or null. */
export function needsKeyedCreate(resource: Ctx['resource']): string | null {
  if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  if (!resource.idempotencyHeader) {
    return `Your config names no idempotency header for ${resource.name}. Add idempotencyHeader, such as "Idempotency-Key", and this check runs.`
  }
  return null
}
