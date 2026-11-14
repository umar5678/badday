// Signs an event, then changes its body. A correct backend rejects it.
import { rejectionCheck, sign } from '../../engine/webhook.ts'

export const webhookTamperedBody = rejectionCheck({
  name: 'webhook-tampered-body',
  promise: 'An event whose body changed after signing is rejected.',
  consequence: 'Someone can change the content of a real event, such as its amount, and your app still accepts it.',
  question: 'if an event that was changed after signing is accepted',
  what: 'a signed event whose body was changed after signing',
  forge(webhook, event) {
    const headers = sign(webhook, JSON.stringify(event))
    return { raw: JSON.stringify({ ...event, changedAfterSigning: true }), headers }
  },
  remedy: 'The signature must cover the exact bytes of the request body. Compute the HMAC over the raw body as it arrived, and refuse the request when it does not match the header.',
})
