// Turns recorded traffic into a config. The traffic is what two test users did in the app:
// a create, a read, a change, a list. badday reads the routes, the shapes and the credentials
// from it, so nobody has to describe the backend by hand.
import type { ActorConfig, Config, ListSpec, ReadRoute, ResourceConfig } from '../engine/types.ts'

/** One request the recorder saw, with its answer. */
export interface Seen {
  /** The user who sent it, by the name of the recording phase. */
  actor: string
  method: string
  /** The path without the query string. */
  path: string
  query: [string, string][]
  /** Request headers, with lower-case names. */
  headers: Record<string, string>
  body: unknown
  status: number
  resBody: unknown
}

export interface Learned {
  config: Config
  /** What badday worked out, one sentence each, for the person to check. */
  notes: string[]
  /** What it could not work out. */
  open: string[]
}

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => !!value && typeof value === 'object' && !Array.isArray(value)
const ok = (seen: Seen) => seen.status >= 200 && seen.status < 300

const STATIC = /\.(js|mjs|css|png|jpe?g|gif|svg|ico|map|woff2?|ttf|html?|txt|webmanifest)$/i
const ACTION = /(^|\/)(login|logout|signin|signup|sign-in|sign-up|register|token|tokens|auth|oauth|session|sessions|refresh|password|verify|otp|me|health|healthcheck|ping)(\/|$)/i
const ID_SHAPE = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,}|[0-9A-HJKMNP-TV-Z]{26})$/i
const WRAPPERS = ['data', 'item', 'result', 'record']
const ARRAY_FIELDS = ['data', 'items', 'results']
const MARKER_NAMES = ['note', 'notes', 'description', 'comment', 'title', 'name', 'subject', 'text', 'body', 'content', 'label', 'summary', 'message']
const LIMIT_NAMES = ['limit', 'per_page', 'perpage', 'page_size', 'pagesize', 'size', 'take', 'count']
const PAGE_NAMES = ['page', 'p', 'page_number', 'pagenumber']
const OFFSET_NAMES = ['offset', 'skip', 'start']
const CURSOR_NAMES = ['cursor', 'after', 'page_token', 'pagetoken', 'starting_after', 'next']
/** Fields that say who owns a record or what it is worth. A client must not be able to set them. */
const SERVER_OWNED = /^(user_?id|owner(_?id)?|account_?id|author(_?id)?|tenant_?id|org(anization)?_?id|created_?by(_?id)?|role|is_?admin|admin|is_?superuser|total|balance|verified|is_?verified)$/i
/** A body field that carries an idempotency key. */
const KEY_FIELD = /^(idempotency_?key|request_?id|transaction_?id|client_?(request_?)?token)$/i
const CREDENTIALS = ['authorization', 'x-api-key', 'x-auth-token', 'cookie']

export const singular = (name: string) => name.endsWith('ies') ? name.slice(0, -3) + 'y' : name.endsWith('s') ? name.slice(0, -1) : name

/** The record in a body: the body itself, or the object one wrapper down. */
function recordIn(body: unknown, prefer?: string): { record: Obj; wrapper: string | null } | null {
  if (!isObj(body)) return null
  if (prefer && isObj(body[prefer])) return { record: body[prefer] as Obj, wrapper: prefer }
  for (const key of WRAPPERS) if (isObj(body[key])) return { record: body[key] as Obj, wrapper: key }
  const inner = Object.entries(body).filter(([, value]) => isObj(value))
  const scalars = Object.values(body).filter(value => !isObj(value) && !Array.isArray(value)).length
  // One object and nothing else beside it is a wrapper. Scalars beside it make the body the record.
  if (inner.length === 1 && scalars === 0) return { record: inner[0][1] as Obj, wrapper: inner[0][0] }
  return { record: body, wrapper: null }
}

/** The rows of a list response, and the field that holds them. */
function rowsIn(body: unknown): { rows: Obj[]; field: string | null } | null {
  if (Array.isArray(body)) return { rows: body.filter(isObj), field: null }
  if (!isObj(body)) return null
  const fields = Object.entries(body).filter(([, value]) => Array.isArray(value))
  const named = ARRAY_FIELDS.map(name => fields.find(([key]) => key === name)).find(Boolean) ?? fields[0]
  return named ? { rows: (named[1] as unknown[]).filter(isObj), field: named[0] } : null
}

interface Group { path: string; creates: Seen[]; lists: Seen[]; gets: Seen[]; updates: Seen[]; removes: Seen[]; ids: Set<string> }

/** The credentials one user sent, as the headers of an actor. The last value wins, because tokens get renewed. */
function actorOf(seen: Seen[]): ActorConfig | null {
  for (const name of CREDENTIALS) {
    const last = [...seen].reverse().find(s => s.headers[name])
    if (!last) continue
    const headers: Record<string, string> = { [name === 'authorization' ? 'Authorization' : name === 'cookie' ? 'Cookie' : name]: last.headers[name] }
    // A cookie session often needs its CSRF header on a write.
    if (name === 'cookie') for (const extra of ['x-csrf-token', 'x-xsrf-token']) if (last.headers[extra]) headers[extra] = last.headers[extra]
    return { headers }
  }
  return null
}

export function learn(seen: Seen[], baseUrl: string): Learned {
  const notes: string[] = []
  const open: string[] = []
  const calls = seen.filter(s => s.method !== 'OPTIONS' && s.method !== 'HEAD' && !STATIC.test(s.path))
  const actorNames = [...new Set(calls.map(s => s.actor))]

  const actors: Record<string, ActorConfig> = {}
  for (const name of actorNames) {
    const actor = actorOf(calls.filter(s => s.actor === name))
    if (actor) actors[name] = actor
    else open.push(`The requests of ${name} carried no Authorization header, cookie or API key, so badday has no credentials for that user.`)
  }
  const [first, second] = Object.keys(actors)
  if (first) notes.push(`${Object.keys(actors).join(' and ')} log in with the ${Object.keys(actors[first].headers)[0]} header.`)
  if (!second) open.push('Only one user was recorded. The access checks need two. Record again and log in as a second user in the second step.')

  // Every value a response held. A path segment that is one of them is the key of a record.
  const values = new Set<string>()
  const collect = (value: unknown, depth = 0) => {
    if (depth > 6) return
    if (typeof value === 'string' && value.length > 0 && value.length <= 120) values.add(value)
    else if (typeof value === 'number') values.add(String(value))
    else if (Array.isArray(value)) value.slice(0, 200).forEach(v => collect(v, depth + 1))
    else if (isObj(value)) Object.values(value).forEach(v => collect(v, depth + 1))
  }
  for (const call of calls) if (ok(call)) collect(call.resBody)

  // A path with and without a slash at the end is one place. The config keeps the spelling the app used.
  const bare = (path: string) => path.length > 1 ? path.replace(/\/+$/, '') : path
  const collections = new Set(calls.filter(s => ok(s) && (s.method === 'POST' || s.method === 'PUT' || (s.method === 'GET' && rowsIn(s.resBody)))).map(s => bare(s.path)))
  const groups = new Map<string, Group>()
  const group = (path: string) => groups.get(path) ?? groups.set(path, { path, creates: [], lists: [], gets: [], updates: [], removes: [], ids: new Set() }).get(path)!

  for (const call of calls) {
    if (!ok(call)) continue
    const path = bare(call.path)
    const cut = path.lastIndexOf('/')
    const parent = path.slice(0, cut)
    const last = decodeURIComponent(path.slice(cut + 1))
    const isItem = cut > 0 && last !== '' && (ID_SHAPE.test(last) || (values.has(last) && collections.has(parent)))
    if (isItem && !ACTION.test(parent)) {
      const g = group(parent)
      g.ids.add(last)
      if (call.method === 'GET') g.gets.push(call)
      else if (call.method === 'DELETE') g.removes.push(call)
      else g.updates.push(call)
    } else if (!ACTION.test(call.path)) {
      // Most backends create with POST. Some create with PUT on the collection.
      if ((call.method === 'POST' || call.method === 'PUT') && isObj(call.body)) group(path).creates.push(call)
      else if (call.method === 'GET' && rowsIn(call.resBody)) group(path).lists.push(call)
    }
  }

  const resources: ResourceConfig[] = []
  // A create with nothing else around it is more likely an action, such as a profile update, than a resource.
  const usable = [...groups.values()].filter(g => (g.creates.length && (g.lists.length || g.gets.length || g.updates.length || g.removes.length)) || (g.lists.length && g.gets.length))
    .sort((a, b) => kinds(b) - kinds(a))
  for (const g of usable) {
    // The name is the last part of the path that is not a version, so /books/v1 is "books".
    const name = (g.path.split('/').filter(part => part && !/^v\d+$/i.test(part)).pop() ?? '').replace(/[^\w-]/g, '')
    if (!name || resources.some(r => r.name === name)) continue
    const resource: ResourceConfig = { name }
    const about: string[] = []
    const mine = (list: Seen[]) => [...list].reverse().find(s => s.actor === first) ?? list[list.length - 1]

    // The create route, and the wrapper around the record.
    const create = mine(g.creates)
    let envelope: string | undefined
    let sentRecord: Obj | null = null
    let gotRecord: Obj | null = null
    if (create) {
      const sent = recordIn(create.body)!
      const got = recordIn(create.resBody, sent.wrapper ?? undefined)
      if (sent.wrapper && (got?.wrapper === sent.wrapper || sent.wrapper === singular(name) || sent.wrapper === name)) {
        envelope = resource.envelope = sent.wrapper
        about.push(`bodies wrap the record in "${envelope}"`)
      }
      sentRecord = envelope ? sent.record : create.body as Obj
      gotRecord = got?.record ?? null
      // A key in the body must not stay in the recorded body, or every create of a run would be the same request.
      const keyField = Object.keys(sentRecord).find(field => KEY_FIELD.test(field) && typeof sentRecord![field] === 'string')
      let body = create.body as Obj
      if (keyField) {
        const { [keyField]: _key, ...rest } = sentRecord
        sentRecord = rest
        body = envelope ? { ...body, [envelope]: rest } : rest
        resource.idempotencyField = keyField
        about.push(`the create body carries an idempotency key in "${keyField}"`)
      }
      resource.create = { method: create.method, path: create.path, body }
      const key = Object.keys(create.headers).find(h => /idempot/i.test(h))
      if (key) { resource.idempotencyHeader = key.replace(/(^|-)([a-z])/g, (_, dash, c) => dash + c.toUpperCase()); about.push(`the create request carries a ${resource.idempotencyHeader} header`) }
    }

    // The list, its rows and its paging.
    const list = mine(g.lists)
    let rows: Obj[] = []
    if (list) {
      const found = rowsIn(list.resBody)!
      rows = found.rows
      const spec: ListSpec = { path: list.path }
      if (found.field && !ARRAY_FIELDS.includes(found.field) && found.field !== name) spec.items = found.field
      const params = new Set(g.lists.flatMap(s => s.query.map(([key]) => key)))
      const pick = (names: string[]) => [...params].find(p => names.includes(p.toLowerCase()))
      const limit = pick(LIMIT_NAMES), page = pick(PAGE_NAMES), offset = pick(OFFSET_NAMES), cursor = pick(CURSOR_NAMES)
      if (limit) spec.limitParam = limit
      if (cursor) { if (cursor !== 'cursor') spec.cursorParam = cursor }
      else if (page) spec.pageParam = page
      else if (offset) spec.offsetParam = offset
      resource.list = Object.keys(spec).length > 1 ? spec : list.path
    }

    // The key of a record: the field whose value showed up in the path of a read, a change or a delete.
    const samples = [gotRecord, ...rows].filter(isObj)
    let idField = [...new Set(samples.flatMap(Object.keys))].find(field => samples.some(row => {
      const value = row[field]
      return (typeof value === 'string' || typeof value === 'number') && g.ids.has(String(value))
    }))
    if (!idField && samples.some(row => 'id' in row)) idField = 'id'
    if (!idField) idField = ['_id', 'uuid', 'slug', 'key'].find(field => samples.some(row => field in row))
    if (idField && idField !== 'id') { resource.idField = idField; about.push(`the app finds a record by its "${idField}"`) }
    if (!idField) open.push(`badday could not tell which field of ${name} holds the id. Open one record in the app while badday records, or name the field in idField.`)

    // A text field for the marker. If the client picks the key of the record, that field is the marker.
    if (sentRecord) {
      const answerNamesRecord = !!gotRecord && !!idField && idField in gotRecord
      if (idField && !answerNamesRecord && typeof sentRecord[idField] === 'string') {
        resource.markerField = idField
        about.push(`the create answer names no record, and the client picks the "${idField}" itself`)
      } else {
        // A known name for free text first. If there is none, the longest value with a space in it, which a
        // person typed. The probe drops the field again if the backend refuses a marker there.
        const typed = Object.entries(sentRecord).filter(([, value]) => typeof value === 'string' && /\s/.test(value) && !/@|^\d{4}-\d\d-\d\d|^https?:/.test(value))
          .sort((a, b) => (b[1] as string).length - (a[1] as string).length)[0]?.[0]
        const marker = MARKER_NAMES.find(field => typeof sentRecord![field] === 'string') ?? typed
        if (marker) resource.markerField = marker
        else open.push(`badday found no free-text field in the create body of ${name}, so it cannot stamp its own records. Name one in markerField if there is one.`)
      }
      const owned = Object.keys(gotRecord ?? rows[0] ?? {}).filter(field => SERVER_OWNED.test(field) && !(field in sentRecord!) && field !== idField)
      if (owned.length) resource.protectedFields = owned
    }

    const item = g.path + '/:id'
    if (g.gets.length) resource.get = item
    const update = mine(g.updates)
    if (update) resource.update = { method: update.method, path: item, ...(isObj(update.body) ? { body: update.body } : {}) }
    if (g.removes.length) resource.remove = { method: 'DELETE', path: item }

    // A route the app itself calls with no credentials is public by design.
    const anonymous = (list: Seen[]) => list.some(s => !CREDENTIALS.some(name => s.headers[name]))
    const open_: ReadRoute[] = []
    if (anonymous(g.lists)) open_.push('list')
    if (anonymous(g.gets)) open_.push('get')
    if (open_.length) { resource.public = open_; about.push(`the app reads the ${open_.join(' and the ')} route with no login, so badday treats it as public`) }

    const routes = [resource.create && 'create', resource.list && 'list', resource.get && 'read', resource.update && 'update', resource.remove && 'delete'].filter(Boolean)
    // One fact per line, so the summary reads as a list and not as one run-on sentence.
    notes.push(`${name}: ${routes.join(', ')} at ${g.path}.`)
    for (const fact of about) notes.push(`${name}: ${fact}.`)
    for (const [route, what] of [['get', 'opened one'], ['update', 'changed one'], ['remove', 'deleted one'], ['list', 'listed them']] as const) {
      if (!resource[route]) open.push(`Nobody ${what} of the ${name} during the recording, so badday knows no ${route === 'remove' ? 'delete' : route} route for them.`)
    }

    // What the second user saw of the first user's records. badday cannot tell a design from a leak, so it asks.
    if (second && !resource.public?.includes('list')) {
      const made = new Set(g.creates.filter(s => s.actor === first).map(s => String(recordIn(s.resBody, envelope)?.record[idField ?? 'id'] ?? '')).filter(Boolean))
      const shown = g.lists.filter(s => s.actor === second).some(s => rowsIn(s.resBody)!.rows.some(row => made.has(String(row[idField ?? 'id']))))
      if (shown) open.push(`The list of ${name} showed ${second} the records of ${first}. If every user is meant to see every record, add "shared": ["list"] to ${name}. If not, badday will report it.`)
    }
    resources.push(resource)
  }
  if (!resources.length) open.push('badday saw no request that creates a record. Create one in the app while badday records.')

  return { config: { baseUrl, actors, resources }, notes, open }
}

const kinds = (g: Group) => [g.creates, g.lists, g.gets, g.updates, g.removes].filter(list => list.length).length
