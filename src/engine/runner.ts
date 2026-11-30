// Runs each check against each resource and builds the result document.
import { randomBytes } from 'node:crypto'
import { Client, redact } from './client.ts'
import { buildModel, isLocalHost, UsageError } from './config.ts'
import { controlsOf, MAPPING_LABEL, needsPerson, packs, standards } from './standards.ts'
import type { Check, CheckResult, Config, Ctx, EvidenceExchange, Exchange, Model, Resource, Result, WebhookConfig } from './types.ts'

export const VERSION = '0.1.2'
const BODY_LIMIT = 2000
const PROBE_TIMEOUT_MS = 4000
const STALL_LIMIT_MS = 90_000
const DROPPED_HEADERS = /^(date|connection|keep-alive|transfer-encoding|content-length)$/i

export interface RunOptions {
  checks: Check[]
  /** Set by --i-own-this-server. Without it badday refuses a target that is not a local address. */
  allowRemote?: boolean
  /** The names of checks or packs to run. Every check if absent. */
  only?: string[]
  /** The names of checks or packs to leave out. */
  skip?: string[]
  /** Called before the first request, with the most records the run can create. */
  onPlan?(plan: { checks: number; records: number }): void
}

function toEvidence(exchanges: Exchange[]): EvidenceExchange[] {
  return exchanges.filter(x => !x.quiet).map(x => {
    const note = [x.note, x.error].filter(Boolean).join('. ') || undefined
    if (!x.response) return { at: Math.round(x.at), actor: x.actor, request: x.request, response: null, note }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(x.response.headers)) {
      if (!DROPPED_HEADERS.test(name)) headers[name] = /^set-cookie$/i.test(name) ? redact(value) : value
    }
    const long = x.response.text.length > BODY_LIMIT
    return {
      at: Math.round(x.at), actor: x.actor, request: x.request, note,
      response: {
        status: x.response.status, ms: Math.round(x.response.ms), headers,
        body: long ? x.response.text.slice(0, BODY_LIMIT) : x.response.body,
        bodyNote: long ? `(body shortened, ${Math.round(x.response.text.length / 1000)} kB)` : undefined,
      },
    }
  })
}

/** The titles are written about the orders of a shop. For another resource, they name its records. */
function named(title: string, resource: Resource): string {
  if (resource.name === 'orders') return title
  const one = resource.singular
  return title.replace(/\ban order\b/g, (/^[aeiou]/i.test(one) ? 'an ' : 'a ') + one).replace(/\borders\b/g, resource.name).replace(/\border\b/g, one)
}

interface Job { check: Check; resource: Resource; webhook?: WebhookConfig }

/** The resource a webhook event points at, through a placeholder such as "$orders.id". */
function resourceOf(webhook: WebhookConfig | undefined, model: Model): Resource {
  const named = JSON.stringify(webhook?.event ?? {}).match(/"\$(\w+)\.id"/)?.[1]
  return model.resources.find(r => r.name === named) ?? model.resources[0]
}

async function runOne({ check, resource, webhook }: Job, model: Model, marker: string, records: Result['records']): Promise<CheckResult> {
  const id = model.resources.length > 1 && check.scope !== 'webhook' ? `${check.name}@${resource.name}` : check.name
  const base = { id, name: check.name, pack: check.pack, resource: resource.name, controls: controlsOf(check.name) }
  const reason = check.needs(resource, model, webhook)
  if (reason) return { ...base, verdict: 'not-configured', title: `We could not test ${check.question}.`, summary: reason }

  const client = new Client(model)
  const tracked = new Map<string, { actor: string; id: string }>()
  const ctx: Ctx = {
    model, resource, webhook, client, marker, owner: model.owner, other: model.other,
    track: (actor, id) => { tracked.set(id, { actor, id }) },
    unidentified: () => { records.unidentified++ },
  }
  let result: CheckResult
  try {
    let outcome = await check.run(ctx)
    // A 429 is a rate limiter, not a refusal. A pass that met one may only have been throttled.
    const limited = client.exchanges.filter(x => x.response?.status === 429).length
    if (outcome.verdict === 'pass' && limited) {
      outcome = {
        ...outcome, verdict: 'warning', title: `We could not tell ${check.question}, because your app limited our request rate.`,
        summary: `${outcome.summary} Your app answered ${limited} of these requests with 429 Too Many Requests, so a refusal here may only mean we were throttled. Raise the rate limit for the test run and run this check again.`,
      }
    }
    const title = outcome.title ?? (outcome.verdict === 'pass' ? check.promise : outcome.verdict === 'fail' ? check.consequence : outcome.verdict === 'warning' ? `We could not tell ${check.question}.` : `We could not test ${check.question}.`)
    result = {
      ...base, verdict: outcome.verdict, title: named(title, resource), summary: outcome.summary, fixPrompt: outcome.fixPrompt,
      evidence: { facts: outcome.facts ?? [], exchanges: toEvidence(client.exchanges) },
    }
  } catch (err) {
    // A check that broke off has proven nothing. It is a warning, never a pass.
    result = {
      ...base, verdict: 'warning', title: `We could not finish testing ${check.question}.`,
      summary: (err as Error).message + '.', evidence: { facts: [], exchanges: toEvidence(client.exchanges) },
    }
  }

  records.created += tracked.size
  if (resource.remove) {
    const cleaner = new Client(model)
    for (const { actor, id } of tracked.values()) {
      const gone = await cleaner.send({ actor, method: resource.remove.method, path: resource.remove.path.replace(':id', encodeURIComponent(id)), quiet: true })
      if (gone.response && (gone.response.status < 300 || gone.response.status === 404)) records.deleted++
    }
  }
  return result
}

/**
 * True if the target still does real work. The probe reads the list of the resource as its owner,
 * because a backend with a stuck database still answers 404 on an unknown path in a millisecond.
 */
async function answers(model: Model, resource: Resource): Promise<boolean> {
  const path = resource.list?.path ?? '/'
  const probe = await new Client(model).send({ actor: resource.list ? model.owner : null, method: 'GET', path, quiet: true, timeoutMs: PROBE_TIMEOUT_MS })
  return !!probe.response
}

/**
 * Looks if the target still answers after a check. If not, waits for it to come back.
 * Returns how long it was gone, in milliseconds, or null if it never came back.
 */
async function stallAfterCheck(model: Model, resource: Resource): Promise<number | null> {
  if (await answers(model, resource)) return 0
  const since = performance.now()
  while (performance.now() - since < STALL_LIMIT_MS) {
    await new Promise(r => setTimeout(r, 1000))
    if (await answers(model, resource)) return Math.round(performance.now() - since) + PROBE_TIMEOUT_MS
  }
  return null
}

/** A check that left the target unable to answer has found something, whatever its own verdict was. */
function withStall(result: CheckResult, ms: number | null): CheckResult {
  const time = ms === null ? `more than ${STALL_LIMIT_MS / 1000} seconds` : `about ${Math.round(ms / 1000)} seconds`
  const facts = [...(result.evidence?.facts ?? []), { label: 'Time your app answered nothing after this check', expected: '0 seconds', actual: time }]
  return {
    ...result,
    verdict: 'fail',
    title: `These requests left your app unable to answer anyone for ${time}.`,
    summary: `${result.summary} After the last request of this check, your app answered nothing for ${time}, not even a plain read of the list.`,
    fixPrompt: result.fixPrompt ?? `My backend stopped answering every request for ${time} after a test sent it the requests of the "${result.name}" check. The requests and their answers are in the evidence. Find what they exhaust: a database connection pool held by open transactions, a blocked event loop, or a worker that died. A burst of requests must slow the backend down, not stop it.`,
    evidence: { facts, exchanges: result.evidence?.exchanges ?? [] },
  }
}

export async function run(config: Config, opts: RunOptions): Promise<Result> {
  const model = buildModel(config)
  if (!isLocalHost(model.base.hostname) && !opts.allowRemote) {
    throw new UsageError(
      `${model.base.host} is not a local address. badday creates records and sends hostile input, and running it against a server you do not own can be illegal. ` +
      'If this server is yours, pass --i-own-this-server.')
  }
  const reach = await new Client(model).send({ method: 'GET', path: '/', quiet: true, timeoutMs: 5000 })
  if (!reach.response) {
    throw new UsageError(`Nothing answers at ${config.baseUrl} (${reach.error}). Start your app, or correct baseUrl in the config.`)
  }

  if (!model.resources.length) throw new UsageError('The config has no resources. Describe one resource, with its create and list routes.')
  const known = new Set(opts.checks.flatMap(c => [c.name, c.pack]))
  const unknown = [...(opts.only ?? []), ...(opts.skip ?? [])].filter(n => !known.has(n))
  if (unknown.length) throw new UsageError(`No check or pack is named ${unknown.join(', ')}. The packs are ${[...new Set(opts.checks.map(c => c.pack))].join(', ')}. "badday list" prints every check.`)
  const picked = opts.checks.filter(c =>
    (!opts.only?.length || opts.only.includes(c.name) || opts.only.includes(c.pack)) && !opts.skip?.includes(c.name) && !opts.skip?.includes(c.pack))
  const jobs: Job[] = picked.flatMap(check => check.scope === 'webhook'
    ? (model.webhooks.length ? model.webhooks : [undefined]).map(webhook => ({ check, webhook, resource: resourceOf(webhook, model) }))
    : model.resources.map(resource => ({ check, resource })))
  opts.onPlan?.({
    checks: jobs.length,
    records: jobs.reduce((sum, j) => sum + (j.check.needs(j.resource, model, j.webhook) ? 0 : j.check.creates), 0),
  })

  const startedAt = new Date()
  const started = performance.now()
  const runId = 'bd-' + randomBytes(3).toString('hex')
  const records = { created: 0, deleted: 0, left: 0, unidentified: 0 }
  const checks: CheckResult[] = []
  // One at a time. Each check gets its own records, and no check shares a moment with another.
  let dead: string | null = null
  for (const [i, job] of jobs.entries()) {
    if (dead) {
      const reason = `Your app stopped answering during the ${dead} check and did not come back, so badday stopped there. Restart your app and run this check alone with --only ${job.check.name}.`
      checks.push({ ...(await runOne({ ...job, check: { ...job.check, needs: () => reason } }, model, runId + '-' + i, records)) })
      continue
    }
    let result = await runOne(job, model, runId + '-' + i, records)
    if (result.verdict !== 'not-configured') {
      const stall = await stallAfterCheck(model, job.resource)
      if (stall !== 0) result = withStall(result, stall)
      if (stall === null) dead = job.check.name
    }
    checks.push(result)
  }
  records.left = records.created - records.deleted

  return {
    tool: { name: 'badday', version: VERSION },
    target: config.baseUrl,
    startedAt: startedAt.toISOString(),
    durationMs: Math.round(performance.now() - started),
    records,
    mappingLabel: MAPPING_LABEL,
    packs: packs.filter(p => checks.some(c => c.pack === p.id)),
    standards,
    needsPerson,
    checks,
  }
}
