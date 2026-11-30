// One user creates 3 records. A second user reads the whole list. A correct backend shows them none of the 3.
import { needsTwoUsers } from '../../engine/access.ts'
import { cap, createMany, listAll } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const COUNT = 3

export const crossUserList: Check = {
  name: 'cross-user-list',
  pack: 'access',
  creates: COUNT,
  promise: "One user's list shows none of another user's records.",
  consequence: "The list shows every user's records to any logged-in user.",
  question: "if the list shows one user's records to another user",
  needs: (resource, model) => needsTwoUsers(resource, model, 'list'),

  async run(ctx) {
    const { resource, owner } = ctx
    const other = ctx.other!
    const mine = await createMany(ctx, owner, COUNT)
    const listed = await listAll(ctx, other, { note: `${cap(other)} reads the list` })
    const leaked = mine.filter(id => listed.has(id))

    const story = `${cap(owner)} created ${COUNT} ${resource.name}. ${cap(other)} read the whole list.`
    const facts = [{ label: `${cap(resource.name)} of ${cap(owner)} in the list of ${cap(other)}`, expected: '0', actual: String(leaked.length) }]
    if (leaked.length) {
      return {
        verdict: 'fail', facts,
        summary: `${story} It held ${leaked.length} of the ${COUNT}.`,
        fixPrompt: `My list route GET ${resource.list!.path} returns records of every user. A test created ${COUNT} ${resource.name} as one user and read the list as a second user, and the list held ${leaked.length} of them.\n\nFilter the list query by the user id of the caller. Take the user id from the verified session, never from a query parameter.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} It held none of them.` }
  },
}
