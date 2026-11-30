// One user creates a record. A second user reads it by id. A correct backend answers 403 or 404.
import { needsTwoUsers } from '../../engine/access.ts'
import { an, cap, createOne, ok, statusOf, withId } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const crossUserRead: Check = {
  name: 'cross-user-read',
  pack: 'access',
  creates: 1,
  promise: "One user cannot read another user's records.",
  consequence: "Any logged-in user can read another user's records by their id.",
  question: "if one user can read another user's records",
  needs: (resource, model) => needsTwoUsers(resource, model, 'get'),

  async run(ctx) {
    const { resource, owner } = ctx
    const other = ctx.other!
    const record = await createOne(ctx, owner)
    const sent = await ctx.client.send({ actor: other, method: 'GET', path: withId(resource.get!, record.id) })
    sent.note = ok(sent) ? `${cap(other)} reads the ${resource.singular} of ${cap(owner)}` : `${cap(other)} is refused with ${statusOf(sent)}`

    const story = `${cap(owner)} created ${an(resource.singular)}. ${cap(other)} asked for it by its id.`
    const facts = [{ label: `${cap(other)} reads ${an(resource.singular)} of ${cap(owner)}`, expected: '403 or 404', actual: ok(sent) ? `${statusOf(sent)}, with the ${resource.singular}` : statusOf(sent) }]
    if (ok(sent)) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered ${statusOf(sent)} with the ${resource.singular}.`,
        fixPrompt: `My backend lets one user read another user's ${resource.singular}. A test created ${an(resource.singular)} as one user, then sent GET ${resource.get} as a second user with the first user's id. The backend answered ${statusOf(sent)} with the record. It must answer 404.\n\nThe likely cause is a lookup by id alone. Add the owner to the query, so the route looks the record up by its id and by the user id of the caller, and answers 404 when nothing matches. Take the user id from the verified session or token, never from the request. Check the update, delete and list routes for the same defect.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${statusOf(sent)}.` }
  },
}
