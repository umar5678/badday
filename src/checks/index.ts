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

export const checks: Check[] = [
  duplicateSubmit, retryLater, keyReuse, keyCrossUser, keyCrossRoute, keylessDuplicate, abandonedRetry, retryInFlight,
]
