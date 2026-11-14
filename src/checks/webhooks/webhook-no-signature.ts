// Sends an event with no signature header. A correct backend rejects it and applies nothing.
import { rejectionCheck } from '../../engine/webhook.ts'

export const webhookNoSignature = rejectionCheck({
  name: 'webhook-no-signature',
  promise: 'An event with no signature is rejected.',
  consequence: 'An event with no signature at all is accepted as a real payment.',
  question: 'if an event with no signature is accepted',
  what: 'an event with no signature',
  forge: (_webhook, event) => ({ raw: JSON.stringify(event), headers: {} }),
  remedy: 'The code skips verification when the signature header is absent. Treat a missing header as a failed verification and refuse the request.',
})
