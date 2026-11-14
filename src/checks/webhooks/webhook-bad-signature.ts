// Sends an event signed with the wrong secret. A correct backend rejects it and applies nothing.
import { rejectionCheck, sign } from '../../engine/webhook.ts'

export const webhookBadSignature = rejectionCheck({
  name: 'webhook-bad-signature',
  promise: 'An event with a wrong signature is rejected.',
  consequence: 'Anyone who knows the webhook address can send a fake payment event, and your app believes it.',
  question: 'if an event with a wrong signature is accepted',
  what: 'an event with a wrong signature',
  forge(webhook, event) {
    const raw = JSON.stringify(event)
    return { raw, headers: sign(webhook, raw, { secret: 'not-the-secret' }) }
  },
  remedy: 'Verify the signature before any other work. Compute the HMAC of the raw request body with the webhook secret, compare it to the signature header with a constant-time comparison, and refuse the request when they differ. Use the raw bytes of the body, not a parsed and re-serialised copy.',
})
