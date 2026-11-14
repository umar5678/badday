// Sends a correctly signed event whose timestamp is 1 hour old. A correct backend rejects it.
import { rejectionCheck, sign } from '../../engine/webhook.ts'

const AGE_S = 3600

export const webhookStaleTimestamp = rejectionCheck({
  name: 'webhook-stale-timestamp',
  promise: 'A correctly signed event that is an hour old is rejected.',
  consequence: 'Someone who captures one real event can replay it an hour later, and your app accepts it.',
  question: 'if an old event can be replayed an hour later',
  what: 'a correctly signed event with a timestamp 1 hour old',
  stripeOnly: true,
  forge(webhook, event) {
    const raw = JSON.stringify(event)
    return { raw, headers: sign(webhook, raw, { timestamp: Math.floor(Date.now() / 1000) - AGE_S }) }
  },
  remedy: 'The signature is valid, so the code must also read the timestamp in the signature header. Refuse any event whose timestamp is more than 5 minutes from the current time.',
})
