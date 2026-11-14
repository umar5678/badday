// Runs each check against each resource and builds the result document.
import { randomBytes } from 'node:crypto'
import { Client, redact } from './client.ts'
import { buildModel, isLocalHost, UsageError } from './config.ts'
import { controlsOf, MAPPING_LABEL, needsPerson, packs, standards } from './standards.ts'
import type { Check, CheckResult, Config, Ctx, EvidenceExchange, Exchange, Model, Resource, Result, WebhookConfig } from './types.ts'

export const VERSION = '0.1.0'
const BODY_LIMIT = 2000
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
  const tracked: { actor: string; id: string }[] = []
  const ctx: Ctx = {
    model, resource, webhook, client, marker, owner: model.owner, other: model.other,
    track: (actor, id) => { tracked.push({ actor, id }) },
  }
  let result: CheckResult
  try {
    const outcome = await check.run(ctx)
    const title = outcome.title ?? (outcome.verdict === 'pass' ? check.promise : outcome.verdict === 'fail' ? check.consequence : outcome.verdict === 'warning' ? `We could not tell ${check.question}.` : `We could not test ${check.question}.`)
    result = {
      ...base, verdict: outcome.verdict, title, summary: outcome.summary, fixPrompt: outcome.fixPrompt,
      evidence: { facts: outcome.facts ?? [], exchanges: toEvidence(client.exchanges) },
    }
  } catch (err) {
    // A check that broke off has proven nothing. It is a warning, never a pass.
    result = {
      ...base, verdict: 'warning', title: `We could not finish testing ${check.question}.`,
      summary: (err as Error).message + '.', evidence: { facts: [], exchanges: toEvidence(client.exchanges) },
    }
  }

  records.created += tracked.length
  if (resource.remove) {
    const cleaner = new Client(model)
    for (const { actor, id } of tracked) {
      const gone = await cleaner.send({ actor, method: resource.remove.method, path: resource.remove.path.replace(':id', encodeURIComponent(id)), quiet: true })
      if (gone.response && (gone.response.status < 300 || gone.response.status === 404)) records.deleted++
    }
  }
  return result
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
  const records = { created: 0, deleted: 0, left: 0 }
  const checks: CheckResult[] = []
  // One at a time. Each check gets its own records, and no check shares a moment with another.
  for (const [i, job] of jobs.entries()) {
    checks.push(await runOne(job, model, runId + '-' + i, records))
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
