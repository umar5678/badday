// The config a user writes, the model the engine builds from it, and the result document every writer reads.

export type Verdict = 'pass' | 'fail' | 'warning' | 'not-configured'

export interface ActorConfig { headers: Record<string, string> }
export interface SlowSpec {
  /** A body that makes the route take `ms` to answer, so badday can cut in while the request runs. */
  body: Record<string, unknown>
  ms: number
}
export interface RouteSpec { method?: string; path: string; body?: Record<string, unknown>; slow?: SlowSpec }
export interface ListSpec {
  path: string
  /** The field that holds the rows. badday looks for data, items and results if this is absent. */
  items?: string
  /** The field that holds the cursor of the next page. */
  nextCursor?: string
  cursorParam?: string
  /** The query parameter that takes a page number, for a list that pages by number. */
  pageParam?: string
  /** The query parameter that takes an offset, for a list that pages by offset. */
  offsetParam?: string
  limitParam?: string
  /** The largest page the backend may return. 100 if absent. */
  maxLimit?: number
}
export interface ResourceConfig {
  name: string
  create?: RouteSpec
  get?: string
  list?: string | ListSpec
  update?: RouteSpec
  remove?: RouteSpec | string
  idField?: string
  /** The field that wraps the record in request and response bodies, such as "article" in { "article": {...} }. */
  envelope?: string
  idempotencyHeader?: string
  /** A field of the create body that carries the idempotency key, for a backend that takes no header. */
  idempotencyField?: string
  /** Says if two identical creates with no idempotency key are two legal records. */
  duplicates?: 'allowed' | 'forbidden'
  protectedFields?: string[]
  /** A free-text field of the create body. badday writes a marker there, to count only its own records. */
  markerField?: string
  /** The read routes that need no login, by design: "list", "get" or both. */
  public?: ReadRoute[]
  /** The read routes that show every user's records to any logged-in user, by design. */
  shared?: ReadRoute[]
}
export type ReadRoute = 'list' | 'get'
export interface WebhookConfig {
  path: string
  signing: { scheme: 'stripe' | 'hmac'; secret: string; header?: string }
  event: Record<string, unknown>
  /** Where badday reads what the event did: a list route, or the name of a resource that has one. */
  effect: { resource?: string; list?: string | ListSpec; settleMs?: number }
}
export interface Config {
  baseUrl: string
  actors: Record<string, ActorConfig>
  resources: ResourceConfig[]
  webhooks?: WebhookConfig[]
}

export interface Route { method: string; path: string; body?: Record<string, unknown>; slow?: SlowSpec }
export interface Resource {
  name: string
  singular: string
  idField: string
  envelope?: string
  create?: Route
  get?: string
  list?: ListSpec
  update?: Route
  remove?: Route
  idempotencyHeader?: string
  idempotencyField?: string
  duplicates?: 'allowed' | 'forbidden'
  protectedFields: string[]
  markerField?: string
  /** Read routes that need no login. */
  public: ReadRoute[]
  /** Read routes where one user sees the records of another, with or without a login. It holds every public route too. */
  shared: ReadRoute[]
}
export interface Model {
  base: URL
  actors: Record<string, ActorConfig>
  /** The first actor owns the records. The second actor, if there is one, attacks them. */
  owner: string
  other: string | null
  resources: Resource[]
  webhooks: WebhookConfig[]
}

export interface Req {
  actor?: string | null
  method: string
  path: string
  headers?: Record<string, string>
  body?: unknown
  /** Bytes to send as they are, for bodies that are not valid JSON. */
  rawBody?: string | Buffer
  note?: string
  /** Bookkeeping, such as the count before a check. The recorder keeps it out of the evidence. */
  quiet?: boolean
  abortAfterMs?: number
  timeoutMs?: number
}
export interface Res { status: number; headers: Record<string, string>; body: unknown; text: string; ms: number }
export interface Exchange {
  at: number
  actor: string | null
  request: { method: string; path: string; headers: Record<string, string>; body?: unknown }
  response: Res | null
  error?: string
  note?: string
  quiet?: boolean
}

export interface Fact { label: string; expected: string; actual: string }
export interface Outcome {
  verdict: Verdict
  summary: string
  /** Replaces the default title, for a warning that needs its own sentence. */
  title?: string
  facts?: Fact[]
  fixPrompt?: string
}

export interface Ctx {
  model: Model
  resource: Resource
  client: import('./client.ts').Client
  owner: string
  other: string | null
  /** Set for a check that runs once per webhook. */
  webhook?: WebhookConfig
  /** Unique to this check in this run. */
  marker: string
  /** Tells the runner about a record the check created, so the runner can delete it. */
  track(actor: string, id: string): void
  /** Tells the runner that a create request succeeded and badday could not tell which record it made. */
  unidentified(): void
}

export interface Check {
  name: string
  pack: string
  /** The most records one run of the check can create. */
  creates: number
  /** The title when the backend keeps the promise. */
  promise: string
  /** The title when the backend breaks it, as a consequence in plain words. */
  consequence: string
  /** Completes "We could not test ...", for a check that cannot run. */
  question: string
  /** A webhook check runs once per configured webhook. Every other check runs once per resource. */
  scope?: 'webhook'
  /** The reason the check cannot run with this config, or null. */
  needs(resource: Resource, model: Model, webhook?: WebhookConfig): string | null
  run(ctx: Ctx): Promise<Outcome>
}

export interface ControlTag { standard: string; id: string }
export interface EvidenceExchange {
  at: number
  actor: string | null
  request: { method: string; path: string; headers: Record<string, string>; body?: unknown }
  response: { status: number; ms: number; headers: Record<string, string>; body?: unknown; bodyNote?: string } | null
  note?: string
}
export interface CheckResult {
  /** The name, or name@resource when the config has more than one resource. */
  id: string
  name: string
  pack: string
  resource: string
  verdict: Verdict
  title: string
  summary: string
  controls: ControlTag[]
  evidence?: { facts: Fact[]; exchanges: EvidenceExchange[] }
  fixPrompt?: string
}
export interface Result {
  tool: { name: string; version: string }
  sample?: boolean
  target: string
  startedAt: string
  durationMs: number
  /** `unidentified` counts create requests that succeeded without naming a record. badday cannot delete what they made. */
  records: { created: number; deleted: number; left: number; unidentified: number }
  mappingLabel: string
  packs: { id: string; title: string; about: string }[]
  standards: { id: string; short: string; title: string; controls: { id: string; title: string }[] }[]
  needsPerson: string[]
  checks: CheckResult[]
}
