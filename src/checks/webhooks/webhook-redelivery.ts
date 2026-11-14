// Delivers one signed event 3 times in a row. A correct backend applies it once.
import { cap, createOne, crashed, ok, statusOf } from '../../engine/resource.ts'
import { delivery, effectName, effects, eventFor, needsWebhook, sign } from '../../engine/webhook.ts'
import type { Check } from '../../engine/types.ts'

const COPIES = 3

export const webhookRedelivery: Check = {
  name: 'webhook-redelivery',
  pack: 'webhooks',
  scope: 'webhook',
  creates: 1,
  promise: 'An event delivered 3 times is applied once.',
  consequence: 'When your payment provider delivers an event again, the payment is recorded again.',
  question: 'if a redelivered event is applied again',
  needs: needsWebhook,

  async run(ctx) {
    const webhook = ctx.webhook!
    const thing = effectName(ctx)
    const record = await createOne(ctx, ctx.owner, { quiet: true })
    const raw = JSON.stringify(eventFor(ctx, record.id))
    const request = delivery(ctx, raw, sign(webhook, raw))

    const sent = []
    for (let i = 0; i < COPIES; i++) sent.push(await ctx.client.send({ ...request }))
    sent.forEach((x, i) => { x.note = `delivery ${i + 1} of ${COPIES}, answered ${statusOf(x)}` })
    const applied = await effects(ctx, record.id, `the ${thing}s for ${record.id}`)

    const story = `We delivered one signed event ${COPIES} times in a row.`
    const facts = [{ label: `${cap(thing)}s recorded for one event, delivered ${COPIES} times`, expected: '1', actual: String(applied) }]
    if (applied > 1) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app recorded ${applied} ${thing}s.`,
        fixPrompt:
          `My webhook route POST ${webhook.path} applies the same event more than once. A test delivered one signed event ${COPIES} times webhook-redelivery0, and the backend recorded ${applied} ${thing}s. It must record 1. Payment providers deliver an event again whenever they are not sure the first delivery arrived.\n\n` +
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
