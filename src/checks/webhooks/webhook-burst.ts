// Delivers 5 copies of one signed event at the same instant. A correct backend applies it once.
import { cap, createOne, crashed, ok, statusOf } from '../../engine/resource.ts'
import { delivery, effectName, effects, eventFor, needsWebhook, sign } from '../../engine/webhook.ts'
import type { Check } from '../../engine/types.ts'

const COPIES = 5

export const webhookBurst: Check = {
  name: 'webhook-burst',
  pack: 'webhooks',
  scope: 'webhook',
  creates: 1,
  promise: '5 copies of one event at the same instant are applied once.',
  consequence: 'Copies of one event that arrive at the same instant are each recorded as a payment.',
  question: 'if copies of one event that arrive together are all applied',
  needs: needsWebhook,

  async run(ctx) {
    const webhook = ctx.webhook!
    const thing = effectName(ctx)
    const record = await createOne(ctx, ctx.owner, { quiet: true })
    const raw = JSON.stringify(eventFor(ctx, record.id))
    const request = delivery(ctx, raw, sign(webhook, raw))

    const sent = await ctx.client.burst(Array.from({ length: COPIES }, () => ({ ...request })))
    sent.forEach((x, i) => { x.note = `delivery ${i + 1} of ${COPIES}, answered ${statusOf(x)}` })
    const applied = await effects(ctx, record.id, `the ${thing}s for ${record.id}`)

    const story = `We delivered ${COPIES} copies of one signed event at the same instant.`
    const facts = [{ label: `${cap(thing)}s recorded for one event, delivered ${COPIES} times`, expected: '1', actual: String(applied) }]
    if (applied > 1) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app recorded ${applied} ${thing}s.`,
        fixPrompt:
          `My webhook route POST ${webhook.path} applies the same event more than once. A test delivered one signed event ${COPIES} times webhook-burst0, and the backend recorded ${applied} ${thing}s. It must record 1. Payment providers deliver an event again whenever they are not sure the first delivery arrived.\n\n` +
          'Save the id of each event in a table with a unique constraint, in the same transaction as the work the event causes. If the insert of the id hits the constraint, answer 200 and do nothing else. A lookup followed by an insert is not enough, because two deliveries can pass the lookup together.',
      }
    }
    if (applied === 0) {
      return { verdict: 'warning', facts, summary: `${story} Your app recorded no ${thing} at all (${[...new Set(sent.map(statusOf))].join(', ')}), so this check proves nothing. Check the signing scheme, the secret and the event in the config.` }
    }
    if (sent.some(crashed)) {
      return { verdict: 'warning', facts, title: 'A repeated webhook event is applied once, and a delivery gets a server error.', summary: `${story} Your app recorded 1 ${thing}, and ${sent.filter(crashed).length} of the deliveries got a server error. The sender will keep retrying those.` }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app recorded 1 ${thing}${sent.every(ok) ? ' and answered every delivery with success' : ''}.` }
  },
}
