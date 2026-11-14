// Calls every configured route with a made-up token. A correct backend answers 401 to each.
import { garbageHeaders, lockedRoutesCheck } from '../../engine/access.ts'

export const garbageToken = lockedRoutesCheck({
  name: 'garbage-token',
  promise: 'Every route refuses a made-up token.',
  consequence: 'Your app accepts a token that nobody issued.',
  question: 'if a made-up token gets through',
  what: 'a made-up token',
  headers: garbageHeaders,
  remedy: 'The code treats an unknown token as a guest or an anonymous user. Verify the token first. If the signature fails or no session matches, answer 401 and stop. Do not fall back to a default user.',
})
