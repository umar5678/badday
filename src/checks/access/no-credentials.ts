// Calls every configured route with no credentials. A correct backend answers 401 to each.
import { lockedRoutesCheck } from '../../engine/access.ts'

export const noCredentials = lockedRoutesCheck({
  name: 'no-credentials',
  promise: 'Every route refuses a request with no credentials.',
  consequence: 'Someone who is not logged in can use parts of your app.',
  question: 'if a request with no credentials gets through',
  what: 'no credentials',
  headers: () => ({}),
  remedy: 'Put the authentication check in one place that every route passes through, such as a middleware on the whole router, and name the few public routes there. A route must not decide by itself to check for a user.',
})
