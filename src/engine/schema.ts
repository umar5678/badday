// The JSON Schema of the config, and a validator that reads it. One source for `badday schema`,
// `badday validate` and the agent brief. Each problem names its path, the problem and the fix.
import type { Config } from './types.ts'

export interface Schema {
  type?: 'string' | 'number' | 'boolean' | 'object' | 'array'
  description?: string
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean | Schema
  items?: Schema
  enum?: string[]
  oneOf?: Schema[]
  minItems?: number
  minProperties?: number
  examples?: unknown[]
}
export interface Problem { path: string; problem: string; fix: string }

const path: Schema = { type: 'string', description: 'A path that starts with "/", such as "/orders".' }
const idPath: Schema = { type: 'string', description: 'A path with ":id" where the id of a record goes, such as "/orders/:id".' }
const body: Schema = { type: 'object', description: 'A JSON body the backend accepts for this route.', additionalProperties: true }

const route = (what: string, method: string, pathSchema: Schema): Schema => ({
  type: 'object',
  description: `The route that ${what}, as { "method": "${method}", "path": "..." }.`,
  required: ['path'],
  additionalProperties: false,
  properties: {
    method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: `The HTTP method. ${method} if absent.` },
    path: pathSchema,
    body,
    slow: {
      type: 'object',
      description: 'A variant of the request that the backend takes a known time to answer. Two replay checks need it, to cut in while a request runs.',
      required: ['body', 'ms'],
      additionalProperties: false,
      properties: {
        body: { type: 'object', description: 'Fields to merge into the body that make the request slow.', additionalProperties: true },
        ms: { type: 'number', description: 'How long the slow request takes, in milliseconds. 300 or more works well.' },
      },
    },
  },
})

const listSpec: Schema = {
  type: 'object',
  description: 'The route that lists records, as { "path": "/orders" }, with the names of its paging parameters.',
  required: ['path'],
  additionalProperties: false,
  properties: {
    path,
    items: { type: 'string', description: 'The field of the response that holds the records. badday tries "data", "items" and "results" if absent.' },
    nextCursor: { type: 'string', description: 'The field of the response that holds the cursor of the next page. badday tries "nextCursor", "next_cursor" and "next" if absent.' },
    cursorParam: { type: 'string', description: 'The query parameter that takes a cursor. "cursor" if absent.' },
    pageParam: { type: 'string', description: 'The query parameter that takes a page number, such as "page". Set it for a list that pages by number and has no cursor.' },
    offsetParam: { type: 'string', description: 'The query parameter that takes an offset, such as "offset". Set it for a list that pages by offset and has no cursor.' },
    limitParam: { type: 'string', description: 'The query parameter that sets the page size, such as "limit". Four checks need it.' },
    maxLimit: { type: 'number', description: 'The largest page the backend may return. 100 if absent.' },
  },
}

export const configSchema: Schema = {
  type: 'object',
  description: 'The badday config. It describes a running backend: where it is, who can log in, and which routes create, read, list, update and delete each resource.',
  required: ['baseUrl', 'actors', 'resources'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string', description: 'Ignored by badday. Editors use it.' },
    baseUrl: { type: 'string', description: 'Where the backend runs, such as "http://localhost:3000".' },
    actors: {
      type: 'object',
      description: 'The test users, by name. The first one owns the records badday creates. The second one tries to reach them, and the access checks need it.',
      minProperties: 1,
      additionalProperties: {
        type: 'object',
        description: 'One test user, as { "headers": { "Authorization": "Bearer <token>" } }.',
        required: ['headers'],
        additionalProperties: false,
        properties: {
          headers: { type: 'object', description: 'The headers that log this user in, such as Authorization or Cookie.', additionalProperties: { type: 'string', description: 'A header value.' } },
        },
      },
    },
    resources: {
      type: 'array',
      description: 'The resources to test. One resource with create and list routes is enough to start.',
      minItems: 1,
      items: {
        type: 'object',
        description: 'One resource, such as orders.',
        required: ['name'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'The plural name of the resource, such as "orders". Reports use it.' },
          create: route('creates a record', 'POST', path),
          get: idPath,
          list: { description: 'The route that lists records. A path, or an object that also names the paging parameters.', oneOf: [path, listSpec] },
          update: route('updates a record', 'PATCH', idPath),
          remove: { description: 'The route that deletes a record. badday uses it to delete what it created.', oneOf: [idPath, route('deletes a record', 'DELETE', idPath)] },
          idField: { type: 'string', description: 'The field of a record that holds its id, or the key the get route looks records up by, such as "slug". "id" if absent.' },
          envelope: { type: 'string', description: 'The field that wraps the record in request and response bodies, such as "article" for { "article": {...} }. badday then writes the marker and reads the id inside it. Leave it out if only responses are wrapped: badday finds a record under "data" or the resource name by itself.' },
          idempotencyHeader: { type: 'string', description: 'The request header that carries an idempotency key, such as "Idempotency-Key". The replay checks need it, or idempotencyField.' },
          idempotencyField: { type: 'string', description: 'A field of the create body that carries the idempotency key, such as "transaction_id". Use it if the backend takes the key in the body and not in a header.' },
          duplicates: { type: 'string', enum: ['allowed', 'forbidden'], description: 'Says if two identical creates with no idempotency key are two legal records.' },
          protectedFields: { type: 'array', description: 'Fields only the server may set, such as ["userId", "total", "status"].', items: { type: 'string', description: 'A field name.' } },
          public: { type: 'array', description: 'The read routes that need no login, by design: ["list"], ["get"] or both. badday then does not report them as open, and does not report that one user can read the records of another there.', items: { type: 'string', enum: ['list', 'get'], description: '"list" or "get".' } },
          shared: { type: 'array', description: 'The read routes where every logged-in user sees the records of every user, by design, such as a public feed: ["list"], ["get"] or both.', items: { type: 'string', enum: ['list', 'get'], description: '"list" or "get".' } },
          markerField: { type: 'string', description: 'A free-text field of the record in the create body, such as "note" or "title". badday writes a marker there, to count only its own records. It can be the same field as idField, for a backend that looks records up by a name the client picks.' },
        },
      },
    },
    webhooks: {
      type: 'array',
      description: 'The webhook routes to test.',
      items: {
        type: 'object',
        description: 'One webhook route.',
        required: ['path', 'signing', 'event', 'effect'],
        additionalProperties: false,
        properties: {
          path,
          signing: {
            type: 'object',
            description: 'How the sender signs an event, as { "scheme": "stripe", "secret": "whsec_..." }.',
            required: ['scheme', 'secret'],
            additionalProperties: false,
            properties: {
              scheme: { type: 'string', enum: ['stripe', 'hmac'], description: '"stripe" for the Stripe-Signature format with a timestamp. "hmac" for a hex HMAC-SHA256 of the body in one header.' },
              secret: { type: 'string', description: 'The signing secret of the test environment.' },
              header: { type: 'string', description: 'The header that carries the signature. "Stripe-Signature" or "X-Signature" if absent.' },
            },
          },
          event: { type: 'object', description: 'An event the backend acts on. Write "$orders.id" where the id of a record of the orders resource goes.', additionalProperties: true },
          effect: {
            type: 'object',
            description: 'Where badday can read what the event did, as { "list": "/payments" }. badday counts the rows that mention the record.',
            additionalProperties: false,
            properties: {
              list: { description: 'A list route that shows what events caused.', oneOf: [path, listSpec] },
              resource: { type: 'string', description: 'The name of a resource in this config whose list shows what events caused.' },
              settleMs: { type: 'number', description: 'How long to wait after a delivery before badday reads the effect, in milliseconds. Set it if the backend answers first and handles the event in a queue.' },
            },
          },
        },
      },
    },
  },
}

const typeOf = (value: unknown) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = row[j]
      row[j] = next
    }
  }
  return row[b.length]
}

function walk(value: unknown, schema: Schema, at: string, out: Problem[]): void {
  const fix = schema.description ?? ''
  if (schema.oneOf) {
    const match = schema.oneOf.find(s => s.type === typeOf(value))
    if (!match) { out.push({ path: at, problem: `is ${typeOf(value)}, and must be ${schema.oneOf.map(s => s.type).join(' or ')}`, fix }); return }
    return walk(value, match, at, out)
  }
  if (schema.type && typeOf(value) !== schema.type) { out.push({ path: at, problem: `is ${typeOf(value)}, and must be ${schema.type}`, fix }); return }
  if (schema.enum && !schema.enum.includes(value as string)) {
    out.push({ path: at, problem: `is "${value}", which is not one of the values badday knows`, fix: `Use one of: ${schema.enum.join(', ')}.` })
  }
  if (schema.type === 'array') {
    const list = value as unknown[]
    if (schema.minItems && list.length < schema.minItems) out.push({ path: at, problem: 'is empty', fix })
    if (schema.items) list.forEach((item, i) => walk(item, schema.items!, `${at}[${i}]`, out))
  }
  if (schema.type === 'object') {
    const object = value as Record<string, unknown>
    const known = schema.properties ?? {}
    const sub = (key: string) => at ? `${at}.${key}` : key
    for (const key of schema.required ?? []) {
      if (object[key] === undefined) out.push({ path: sub(key), problem: 'is missing', fix: `Add it. ${known[key]?.description ?? ''}`.trim() })
    }
    if (schema.minProperties && Object.keys(object).length < schema.minProperties) out.push({ path: at, problem: 'is empty', fix })
    for (const [key, child] of Object.entries(object)) {
      if (child === undefined) continue
      if (known[key]) walk(child, known[key], sub(key), out)
      else if (typeof schema.additionalProperties === 'object') walk(child, schema.additionalProperties, sub(key), out)
      else if (schema.additionalProperties === false) {
        const near = Object.keys(known).find(k => distance(k.toLowerCase(), key.toLowerCase()) <= 2)
        out.push({ path: sub(key), problem: 'is not a key badday knows', fix: near ? `Did you mean "${near}"? Rename the key.` : `Remove it. The keys here are: ${Object.keys(known).filter(k => k !== '$schema').join(', ')}.` })
      }
    }
  }
}

/** Every problem of a config. An empty list means badday can run with it. */
export function validateConfig(value: unknown): Problem[] {
  const out: Problem[] = []
  walk(value, configSchema, '', out)
  if (out.length) return out

  const config = value as Config
  try {
    const url = new URL(config.baseUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error()
  } catch {
    out.push({ path: 'baseUrl', problem: `is "${config.baseUrl}", which is not an http or https URL`, fix: 'Write it like "http://localhost:3000".' })
  }
  const slash = (at: string, p: string | undefined) => {
    if (p !== undefined && !p.startsWith('/')) out.push({ path: at, problem: `is "${p}", which does not start with "/"`, fix: `Write it as "/${p}". badday adds it to baseUrl.` })
  }
  const withId = (at: string, p: string | undefined) => {
    slash(at, p)
    if (p !== undefined && !p.includes(':id')) out.push({ path: at, problem: `is "${p}", which has no ":id"`, fix: 'Write ":id" where the id of a record goes, such as "/orders/:id".' })
  }
  config.resources.forEach((r, i) => {
    const at = `resources[${i}]`
    slash(`${at}.create.path`, r.create?.path)
    slash(typeof r.list === 'string' ? `${at}.list` : `${at}.list.path`, typeof r.list === 'string' ? r.list : r.list?.path)
    withId(`${at}.get`, r.get)
    withId(`${at}.update.path`, r.update?.path)
    withId(typeof r.remove === 'string' ? `${at}.remove` : `${at}.remove.path`, typeof r.remove === 'string' ? r.remove : r.remove?.path)
    if (!r.create && !r.list) out.push({ path: at, problem: 'has no create route and no list route', fix: 'Add create, list or both. With neither, no check can run against this resource.' })
    const record = r.envelope ? r.create?.body?.[r.envelope] : r.create?.body
    if (r.envelope && r.create?.body && typeof record !== 'object') {
      out.push({ path: `${at}.envelope`, problem: `names "${r.envelope}", and the create body has no object in that field`, fix: `Write the create body as { "${r.envelope}": { ... } }, or remove envelope if the backend takes the fields at the top level.` })
    }
    if (r.idempotencyHeader && r.idempotencyField) out.push({ path: `${at}.idempotencyField`, problem: 'is set together with idempotencyHeader', fix: 'Keep the one your backend reads, and remove the other.' })
    if (r.markerField && record && typeof (record as Record<string, unknown>)[r.markerField] === 'object') {
      out.push({ path: `${at}.markerField`, problem: `names "${r.markerField}", which is not a text field in the create body`, fix: 'Name a field that takes free text, such as a note or a description.' })
    }
  })
  ;(config.webhooks ?? []).forEach((w, i) => {
    const at = `webhooks[${i}]`
    slash(`${at}.path`, w.path)
    if (!w.effect.list && !w.effect.resource) out.push({ path: `${at}.effect`, problem: 'has no list and no resource', fix: 'Add "list" with a route that shows what an event caused, such as "/payments".' })
    if (w.effect.resource && !w.effect.list && !config.resources.some(r => r.name === w.effect.resource && r.list)) {
      out.push({ path: `${at}.effect.resource`, problem: `is "${w.effect.resource}", and no resource of that name with a list route exists in this config`, fix: `Use one of: ${config.resources.filter(r => r.list).map(r => r.name).join(', ') || 'none exist yet'}. Or set effect.list to a route.` })
    }
  })
  return out
}
