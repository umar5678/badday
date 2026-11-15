// What the webhook checks share: building an event, signing it, delivering it, and counting what it did.
import { createHmac } from 'node:crypto'
import { an, createOne, ok, sleep, statusOf, walk } from './resource.ts'
import type { Check, Ctx, Exchange, ListSpec, Model, Resource, WebhookConfig } from './types.ts'

let counter = 0

function effectList(model: Model, webhook: WebhookConfig): { spec: ListSpec; name: string } | null {
  const { list, resource } = webhook.effect ?? {}
  if (list) {
    const spec = typeof list === 'string' ? { path: list } : list
    return { spec, name: resource ?? spec.path.split('?')[0].split('/').filter(Boolean).pop() ?? 'effects' }
  }
  const named = model.resources.find(r => r.name === resource)
  return named?.list ? { spec: named.list, name: named.name } : null
}

export function needsWebhook(resource: Resource, model: Model, webhook?: WebhookConfig): string | null {
  if (!webhook) return 'Your config describes no webhook. Add one under webhooks and this check runs.'
  if (!resource.create) return `The webhook event points at the ${resource.name} resource, which has no create route in your config. Add one and this check runs.`
  if (!effectList(model, webhook)) return 'badday counts what an event did by reading a list. Give the webhook an effect with a list route, such as { list: "/payments" }.'
  return null
}

/** What the effect list holds, in the singular, such as "payment". */
export function effectName(ctx: Ctx): string {
  const { name } = effectList(ctx.model, ctx.webhook!)!
  return name.endsWith('s') ? name.slice(0, -1) : name
}

/** The event of the config, pointed at one record, with an id of its own. */
export function eventFor(ctx: Ctx, recordId: string, change: Record<string, unknown> = {}): Record<string, unknown> {
  const fill = (value: unknown): unknown => {
    if (typeof value === 'string') return /^\$\w+\.id$/.test(value) ? recordId : value
    if (Array.isArray(value)) return value.map(fill)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]))
    return value
  }
  return { id: `evt_${ctx.marker}_${++counter}`, ...(fill(ctx.webhook!.event) as object), ...change }
}

/** The signature headers for a body. `secret` and `timestamp` exist so a check can forge a bad one. */
export function sign(webhook: WebhookConfig, raw: string, opts: { secret?: string; timestamp?: number } = {}): Record<string, string> {
  const { scheme, header } = webhook.signing
  const secret = opts.secret ?? webhook.signing.secret
  if (scheme === 'stripe') {
    const t = opts.timestamp ?? Math.floor(Date.now() / 1000)
    return { [header ?? 'Stripe-Signature']: `t=${t},v1=${createHmac('sha256', secret).update(t + '.' + raw).digest('hex')}` }
  }
  return { [header ?? 'X-Signature']: createHmac('sha256', secret).update(raw).digest('hex') }
}

export const delivery = (ctx: Ctx, raw: string, headers: Record<string, string>, note?: string) =>
  ({ actor: null, method: 'POST', path: ctx.webhook!.path, rawBody: raw, headers: { 'Content-Type': 'application/json', ...headers }, note })

export const deliver = (ctx: Ctx, raw: string, headers: Record<string, string>, note?: string): Promise<Exchange> =>
  ctx.client.send(delivery(ctx, raw, headers, note))

/** How many rows of the effect list mention one record. Each check pays its own record, so this counts only its own events. */
export async function effects(ctx: Ctx, recordId: string, note: string): Promise<number> {
  const { spec, name } = effectList(ctx.model, ctx.webhook!)!
  // A backend that answers first and works later needs a moment before the effect shows.
  if (ctx.webhook!.effect.settleMs) await sleep(ctx.webhook!.effect.settleMs)
  const rows = await walk(ctx, ctx.owner, spec, name, { note })
  return rows.filter(row => JSON.stringify(row).includes(JSON.stringify(recordId))).length
}

interface Forgery {
  name: string
  promise: string
  consequence: string
  question: string
  /** Completes "We sent ...". */
  what: string
  stripeOnly?: boolean
  forge(webhook: WebhookConfig, event: Record<string, unknown>): { raw: string; headers: Record<string, string> }
  remedy: string
}

/**
 * A check that sends an event the backend must turn away. It also sends a correct event for a
 * second record. If the backend turns that one away too, the refusal proves nothing, and the
 * result is a warning.
 */
export function rejectionCheck(spec: Forgery): Check {
  return {
    name: spec.name,
    pack: 'webhooks',
    scope: 'webhook',
    creates: 2,
    promise: spec.promise,
    consequence: spec.consequence,
    question: spec.question,

    needs(resource, model, webhook) {
      const reason = needsWebhook(resource, model, webhook)
      if (reason) return reason
      if (spec.stripeOnly && webhook!.signing.scheme !== 'stripe') {
        return 'The webhook in your config uses plain HMAC signing, which carries no timestamp. This check needs the Stripe signing scheme.'
      }
      return null
    },

    async run(ctx) {
      const webhook = ctx.webhook!
      const thing = effectName(ctx)
      const target = await createOne(ctx, ctx.owner, { quiet: true })
      const control = await createOne(ctx, ctx.owner, { quiet: true })

      const forged = spec.forge(webhook, eventFor(ctx, target.id))
      const bad = await deliver(ctx, forged.raw, forged.headers, spec.what)
      const applied = await effects(ctx, target.id, `the ${thing}s for ${target.id}`)
      bad.note = `${spec.what}, ${ok(bad) ? 'accepted' : 'refused'} with ${statusOf(bad)}`

      const raw = JSON.stringify(eventFor(ctx, control.id))
      const good = await deliver(ctx, raw, sign(webhook, raw), 'a correct event for a second record, as the control')
      const controlApplied = await effects(ctx, control.id, `the ${thing}s for ${control.id}`)

      const facts = [
        { label: `The answer to ${spec.what}`, expected: 'a refusal', actual: statusOf(bad) },
        { label: `${thing[0].toUpperCase() + thing.slice(1)}s it caused`, expected: '0', actual: String(applied) },
      ]
      if (!ok(good) || controlApplied === 0) {
        return { verdict: 'warning', facts, summary: `Your app also turned away a correctly signed event (${statusOf(good)}, ${controlApplied} ${thing}s), so its answer to ${spec.what} proves nothing. Check the signing scheme and the secret in the config.` }
      }
      if (applied > 0) {
        return {
          verdict: 'fail', facts,
          summary: `We sent ${spec.what}. Your app answered ${statusOf(bad)} and recorded ${applied === 1 ? `${an(thing)}` : `${applied} ${thing}s`}.`,
          fixPrompt: `My webhook route POST ${webhook.path} accepts ${spec.what}. A test sent one and the backend recorded ${an(thing)} for it. It must answer 400 or 401 and change nothing.\n\n${spec.remedy}`,
        }
      }
      if (ok(bad)) {
        return { verdict: 'warning', facts, title: `The webhook answers with success to ${spec.what}.`, summary: `We sent ${spec.what}. Your app answered ${statusOf(bad)} and recorded no ${thing}. A refusal with 400 or 401 is the right answer, so the sender learns the event was not accepted.` }
      }
      return { verdict: 'pass', facts, summary: `We sent ${spec.what}. Your app answered ${statusOf(bad)} and recorded no ${thing}.` }
    },
  }
}
