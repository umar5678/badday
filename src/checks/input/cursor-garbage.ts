// Sends a cursor of random bytes to the list. A correct backend answers 400, not 500.
import { randomBytes } from 'node:crypto'
import { crashed, listPath, needsCursor, NO_CURSOR, ok, realCursor, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const cursorGarbage: Check = {
  name: 'cursor-garbage',
  pack: 'input',
  creates: 3,
  promise: 'A cursor of random bytes gets a 400, not a crash.',
  consequence: 'A made-up page cursor crashes your list route.',
  question: 'if a made-up cursor crashes the list',
  needs: needsCursor,

  async run(ctx) {
    const spec = ctx.resource.list!
    // The real cursor only proves that this list pages by cursor. The check sends random bytes.
    if (!await realCursor(ctx, ctx.owner)) return { verdict: 'not-configured', summary: NO_CURSOR }
    const garbage = randomBytes(24).toString('base64url')
    const sent = await ctx.client.send({ actor: ctx.owner, method: 'GET', path: listPath(spec, { [spec.cursorParam ?? 'cursor']: garbage }), note: 'a cursor of 24 random bytes' })

    const facts = [{ label: 'The answer to a cursor of random bytes', expected: '400', actual: statusOf(sent) }]
    if (crashed(sent)) {
      return {
        verdict: 'fail', facts,
        summary: `We asked for the list with a cursor of random bytes. Your app answered ${statusOf(sent)}.`,
        fixPrompt: `My list route GET ${spec.path} crashes on a bad cursor. A test sent a cursor of random bytes and the backend answered ${statusOf(sent)}. It must answer 400.\n\nWrap the decoding of the cursor in error handling. If the cursor does not decode, or does not hold the fields the code expects with the right types, answer 400 with a short message. Never pass a decoded cursor to the database before it is validated.`,
      }
    }
    if (ok(sent)) return { verdict: 'warning', facts, title: 'A cursor of random bytes is accepted without an error.', summary: `We asked for the list with a cursor of random bytes. Your app answered ${statusOf(sent)} with a page. A client with a damaged cursor then reads the wrong page and never learns it.` }
    return { verdict: 'pass', facts, summary: `We asked for the list with a cursor of random bytes. Your app answered ${statusOf(sent)}.` }
  },
}
