// Takes a real cursor, removes its last 4 characters, and sends it. A correct backend answers 400.
import { crashed, listPath, needsCursor, NO_CURSOR, ok, realCursor, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const cursorTruncated: Check = {
  name: 'cursor-truncated',
  pack: 'input',
  creates: 3,
  promise: 'A damaged cursor gets a 400.',
  consequence: 'A page cursor that lost its last characters, as happens with a cut-off link, crashes your list route.',
  question: 'if a damaged cursor crashes the list',
  needs: needsCursor,

  async run(ctx) {
    const spec = ctx.resource.list!
    const real = await realCursor(ctx, ctx.owner)
    if (!real) return { verdict: 'not-configured', summary: NO_CURSOR }
    const sent = await ctx.client.send({ actor: ctx.owner, method: 'GET', path: listPath(spec, { [spec.cursorParam ?? 'cursor']: real.cursor.slice(0, -4) }), note: 'the real cursor with its last 4 characters removed' })

    const story = 'We took a real cursor, removed its last 4 characters and asked for that page.'
    const facts = [{ label: 'The answer to a cursor with 4 characters missing', expected: '400', actual: statusOf(sent) }]
    if (crashed(sent)) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered ${statusOf(sent)}.`,
        fixPrompt: `My list route GET ${spec.path} crashes on a damaged cursor. A test removed the last 4 characters of a real cursor and the backend answered ${statusOf(sent)}. It must answer 400.\n\nWrap the decoding of the cursor in error handling and validate the decoded value. Answer 400 when the cursor does not decode or a field is missing.`,
      }
    }
    if (ok(sent)) return { verdict: 'warning', facts, title: 'A damaged cursor is accepted without an error.', summary: `${story} Your app answered ${statusOf(sent)} with a page, and the client cannot know it is the wrong one.` }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${statusOf(sent)}.` }
  },
}
