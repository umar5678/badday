// One user creates a record. A second user updates it. A correct backend refuses, and the record is unchanged.
import { needsTwoUsers, readAs } from '../../engine/access.ts'
import { an, cap, createOne, ok, statusOf, withId } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const crossUserUpdate: Check = {
  name: 'cross-user-update',
  pack: 'access',
  creates: 1,
  promise: "One user cannot change another user's records.",
  consequence: "Any logged-in user can change another user's records.",
  question: "if one user can change another user's records",
  needs: (resource, model) => needsTwoUsers(resource, model, 'update'),

  async run(ctx) {
    const { resource, owner } = ctx
    const other = ctx.other!
    const update = resource.update!
    const record = await createOne(ctx, owner)
    const before = resource.get ? await readAs(ctx, owner, record.id, `${cap(owner)} reads it before`) : null
    const sent = await ctx.client.send({ actor: other, method: update.method, path: withId(update.path, record.id), body: update.body ?? {} })
    sent.note = ok(sent) ? `${cap(other)} updates the ${resource.singular} of ${cap(owner)}` : `${cap(other)} is refused with ${statusOf(sent)}`
    const after = resource.get ? await readAs(ctx, owner, record.id, `${cap(owner)} reads it after`) : null
    const changed = !!before && JSON.stringify(before) !== JSON.stringify(after)

    const story = `${cap(owner)} created ${an(resource.singular)}. ${cap(other)} sent an update for it.`
    const facts = [
      { label: `The answer to the update by ${cap(other)}`, expected: '403 or 404', actual: statusOf(sent) },
      ...(before ? [{ label: `The ${resource.singular}, when ${cap(owner)} reads it afterwards`, expected: 'unchanged', actual: changed ? 'changed' : 'unchanged' }] : []),
    ]
    if (ok(sent) || changed) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered ${statusOf(sent)}${changed ? `, and the ${resource.singular} changed` : ''}.`,
        fixPrompt: `My backend lets one user change another user's ${resource.singular}. A test created ${an(resource.singular)} as one user, then sent ${update.method} ${update.path} as a second user. The backend answered ${statusOf(sent)}. It must answer 404 and change nothing.\n\nAdd the owner to the query of the update, so it matches the record by its id and by the user id of the caller. If no row matches, answer 404. Take the user id from the verified session, never from the request.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${statusOf(sent)}${before ? `, and the ${resource.singular} was unchanged when ${cap(owner)} read it afterwards` : ''}.` }
  },
}
