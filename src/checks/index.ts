// Every check that exists, in the order the report shows them.
import type { Check } from '../engine/types.ts'
import { duplicateSubmit } from './replay/duplicate-submit.ts'

export const checks: Check[] = [
  duplicateSubmit,
]
