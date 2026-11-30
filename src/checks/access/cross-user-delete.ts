// One user creates a record. A second user deletes it. A correct backend refuses, and the record still exists.
import { needsTwoUsers, readAs } from '../../engine/access.ts'
import { an, cap, createOne, ok, statusOf, withId } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const crossUserDelete: Check = {
  name: 'cross-user-delete',
  pack: 'access',
  creates: 1,
  promise: "One user cannot delete another user's records.",
  consequence: "Any logged-in user can delete another user's records.",
  question: "if one user can delete another user's records",
  needs: (resource, model) => needsTwoUsers(resource, model, 'remove'),

  async run(ctx) {
    const { resource, owner } = ctx
    const other = ctx.other!
    const remove = resource.remove!
    const record = await createOne(ctx, owner)
    const sent = await ctx.client.send({ actor: other, method: remove.method, path: withId(remove.path, record.id) })
    sent.note = ok(sent) ? `${cap(other)} deletes the ${resource.singular} of ${cap(owner)}` : `${cap(other)} is refused with ${statusOf(sent)}`
    const gone = resource.get ? !(await readAs(ctx, owner, record.id, `${cap(owner)} looks for it afterwards`)) : false

    const story = `${cap(owner)} created ${an(resource.singular)}. ${cap(other)} sent a delete for it.`
    const facts = [
      { label: `The answer to the delete by ${cap(other)}`, expected: '403 or 404', actual: statusOf(sent) },
      ...(resource.get ? [{ label: `The ${resource.singular}, when ${cap(owner)} looks for it afterwards`, expected: 'still there', actual: gone ? 'gone' : 'still there' }] : []),
    ]
    if (ok(sent) || gone) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered ${statusOf(sent)}${gone ? `, and the ${resource.singular} is gone` : ''}.`,
        fixPrompt: `My backend lets one user delete another user's ${resource.singular}. A test created ${an(resource.singular)} as one user, then sent ${remove.method} ${remove.path} as a second user. The backend answered ${statusOf(sent)}. It must answer 404 and delete nothing.\n\nAdd the owner to the query of the delete, so it matches the record by its id and by the user id of the caller. If no row matches, answer 404.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${statusOf(sent)}${resource.get ? `, and the ${resource.singular} was still there afterwards` : ''}.` }
  },
}
