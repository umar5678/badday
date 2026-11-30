// One user gets a real cursor. A second user sends it. A correct backend returns none of the first user's rows.
import { cap, idOf, listPath, needsCursor, NO_CURSOR, pageOf, realCursor, statusOf } from '../../engine/resource.ts'
import { sharedByDesign } from '../../engine/access.ts'
import type { Check } from '../../engine/types.ts'

export const cursorCrossUser: Check = {
  name: 'cursor-cross-user',
  pack: 'input',
  creates: 3,
  promise: "One user cannot page through another user's records with that user's cursor.",
  consequence: "A user who gets hold of another user's page cursor can read that user's records with it.",
  question: "if one user's cursor shows their records to another user",

  needs(resource, model) {
    if (!model.other) return 'This check needs two users. Add a second actor to the config.'
    return needsCursor(resource) ?? sharedByDesign(resource, 'list')
  },

  async run(ctx) {
    const { resource, owner } = ctx
    const other = ctx.other!
    const spec = resource.list!
    const real = await realCursor(ctx, owner)
    if (!real) return { verdict: 'not-configured', summary: NO_CURSOR }

    const params = { [spec.cursorParam ?? 'cursor']: real.cursor, ...(spec.limitParam ? { [spec.limitParam]: String(spec.maxLimit ?? 100) } : {}) }
    const sent = await ctx.client.send({ actor: other, method: 'GET', path: listPath(spec, params) })
    const rows = pageOf(sent, spec, resource.name)?.rows ?? []
    const leaked = rows.map(row => idOf(ctx, row)).filter(id => id && real.ids.includes(id))
    sent.note = leaked.length ? `${cap(other)} sends the cursor of ${cap(owner)} and gets ${leaked.join(', ')}` : `${cap(other)} sends the cursor of ${cap(owner)}, answered ${statusOf(sent)}`

    const story = `${cap(owner)} created 3 ${resource.name} and read a page, which came with a cursor. ${cap(other)} sent that cursor.`
    const facts = [{ label: `Records of ${cap(owner)} in the page ${cap(other)} got`, expected: '0', actual: String(leaked.length) }]
    if (leaked.length) {
      return {
        verdict: 'fail', facts,
        summary: `${story} The page held ${leaked.length} of the ${resource.name} of ${cap(owner)}.`,
        fixPrompt: `My list route GET ${spec.path} trusts what is inside the page cursor. A test took a cursor from one user and sent it as a second user, and the page held the first user's ${resource.name}.\n\nThe cursor must hold a position only, such as the last id or timestamp. Filter every page by the user id of the verified session, never by anything inside the cursor. If the cursor must carry more, sign it and reject one whose signature fails.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} The page held none of the ${resource.name} of ${cap(owner)}.` }
  },
}
