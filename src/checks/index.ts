// Every check that exists, in the order the report shows them.
import type { Check } from '../engine/types.ts'
import { abandonedRetry } from './replay/abandoned-retry.ts'
import { duplicateSubmit } from './replay/duplicate-submit.ts'
import { keyCrossRoute } from './replay/key-cross-route.ts'
import { keyCrossUser } from './replay/key-cross-user.ts'
import { keyReuse } from './replay/key-reuse.ts'
import { keylessDuplicate } from './replay/keyless-duplicate.ts'
import { retryInFlight } from './replay/retry-in-flight.ts'
import { retryLater } from './replay/retry-later.ts'
import { webhookBadSignature } from './webhooks/webhook-bad-signature.ts'
import { webhookBurst } from './webhooks/webhook-burst.ts'
import { webhookNoSignature } from './webhooks/webhook-no-signature.ts'
import { webhookRedelivery } from './webhooks/webhook-redelivery.ts'
import { webhookStaleTimestamp } from './webhooks/webhook-stale-timestamp.ts'
import { webhookTamperedBody } from './webhooks/webhook-tampered-body.ts'
import { webhookUnknownType } from './webhooks/webhook-unknown-type.ts'
import { bodyTooLarge } from './input/body-too-large.ts'
import { brokenJson } from './input/broken-json.ts'
import { cursorCrossUser } from './input/cursor-cross-user.ts'
import { cursorGarbage } from './input/cursor-garbage.ts'
import { cursorTruncated } from './input/cursor-truncated.ts'
import { errorLeak } from './input/error-leak.ts'
import { limitHuge } from './input/limit-huge.ts'
import { limitInvalid } from './input/limit-invalid.ts'
import { listWalkUnderWrites } from './input/list-walk-under-writes.ts'

export const checks: Check[] = [
  duplicateSubmit, retryLater, keyReuse, keyCrossUser, keyCrossRoute, keylessDuplicate, abandonedRetry, retryInFlight,
  webhookRedelivery, webhookBurst, webhookBadSignature, webhookNoSignature, webhookStaleTimestamp, webhookTamperedBody, webhookUnknownType,
  cursorGarbage, cursorTruncated, cursorCrossUser, limitHuge, limitInvalid, listWalkUnderWrites, bodyTooLarge, brokenJson, errorLeak,
]
