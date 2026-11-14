// Sends a correctly signed event of a type the backend does not know.
// A correct backend answers 2xx, applies nothing, and does not crash.
import { an, cap, crashed, createOne, ok, statusOf } from '../../engine/resource.ts'
import { deliver, effectName, effects, eventFor, needsWebhook, sign } from '../../engine/webhook.ts'
import type { Check } from '../../engine/types.ts'

const UNKNOWN = 'badday.unknown'

export const webhookUnknownType: Check = {
  name: 'webhook-unknown-type',
  pack: 'webhooks',
  scope: 'webhook',
  creates: 1,
  promise: 'An event of an unknown type gets a 2xx and changes nothing.',
  consequence: 'An event of a type your app does not know makes the webhook fail, and the provider retries it for days.',
  question: 'if an event of an unknown type breaks the webhook',

  needs(resource, model, webhook) {
    const reason = needsWebhook(resource, model, webhook)
    if (reason) return reason
    return typeof webhook!.event.type === 'string' ? null : 'The event in your config has no type field, so badday cannot send one of an unknown type.'
  },

  async run(ctx) {
    const webhook = ctx.webhook!
    const thing = effectName(ctx)
    const record = await createOne(ctx, ctx.owner, { quiet: true })
    const raw = JSON.stringify(eventFor(ctx, record.id, { type: UNKNOWN }))
    const sent = await deliver(ctx, raw, sign(webhook, raw), `a signed event of the type ${UNKNOWN}`)
    const applied = await effects(ctx, record.id, `the ${thing}s for ${record.id}`)

    const story = `We sent a correctly signed event of the type ${UNKNOWN}.`
    const facts = [
      { label: 'The answer to an event of an unknown type', expected: '2xx', actual: statusOf(sent) },
      { label: `${cap(thing)}s it caused`, expected: '0', actual: String(applied) },
    ]
    if (crashed(sent) || applied > 0) {
      return {
        verdict: 'fail', facts,
        title: applied > 0 && !crashed(sent) ? `An event of an unknown type is applied as if it were ${an(thing)}.` : undefined,
        summary: `${story} Your app answered ${statusOf(sent)} and recorded ${applied} ${thing}s.`,
        fixPrompt:
          `My webhook route POST ${webhook.path} does not handle an event type it does not know. A test sent a correctly signed event of the type "${UNKNOWN}" and the backend answered ${statusOf(sent)}. Providers add event types over time, and they retry every delivery that does not get a 2xx.\n\n` +
          'Verify the signature first. Then look the event type up in the set of types the code handles. For any other type, answer 200 and do nothing.',
      }
    }
    if (!ok(sent)) {
      return { verdict: 'warning', facts, title: 'An event of an unknown type is refused, so the provider will keep sending it.', summary: `${story} Your app answered ${statusOf(sent)} and changed nothing. Answer 200 for types you do not handle, or the provider retries the event and may disable the webhook.` }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${statusOf(sent)} and recorded nothing.` }
  },
}
