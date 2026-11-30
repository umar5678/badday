// One user sends a create request with a key. A second user sends the same request with the same key.
// A correct backend never gives the second user the first user's response.
import { an, cap, createdId, createReq, keyed, keyName, needsKeyedCreate, newRecords, ok, snapshot } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const keyCrossUser: Check = {
  name: 'key-cross-user',
  pack: 'replay',
  creates: 2,
  promise: "One user's key never returns another user's response.",
  consequence: "A user who sends another user's key gets that user's order back.",
  question: "if one user's key returns another user's response",

  needs(resource, model) {
    if (!model.other) return 'This check needs two users. Add a second actor to the config.'
    return needsKeyedCreate(resource)
  },

  async run(ctx) {
    const { resource, owner, client } = ctx
    const other = ctx.other!
    const { singular } = resource
    const before = await snapshot(ctx, owner)
    const req = keyed(resource, createReq(ctx, owner), ctx.marker + '-shared')

    const mine = await client.send({ ...req })
    const myId = createdId(ctx, mine)
    mine.note = myId ? `${cap(owner)} created ${myId}` : 'the first request'
    const theirs = await client.send({ ...req, actor: other })
    const theirId = createdId(ctx, theirs)
    const leaked = !!myId && theirId === myId
    theirs.note = !ok(theirs) ? `refused with ${theirs.response?.status ?? 'no answer'}`
      : leaked ? `${cap(other)} got ${myId}, the ${singular} of ${cap(owner)}` : `${cap(other)} created ${theirId}, their own ${singular}`

    await newRecords(ctx, owner, before, [myId])
    if (theirId && !leaked) ctx.track(other, theirId)

    const story = `${cap(owner)} sent one ${singular} with a key. ${cap(other)} sent the same request with the same key.`
    const facts = [{ label: `What ${cap(other)} gets back`, expected: `${an(singular)} of their own, or a refusal`, actual: leaked ? `${myId}, which belongs to ${cap(owner)}` : theirId ?? String(theirs.response?.status ?? 'no answer') }]

    if (!myId) return { verdict: 'warning', facts, summary: `Your app refused the first create request with ${mine.response?.status ?? 'no answer'}, so this check proves nothing.` }
    if (leaked) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered ${cap(other)} with the ${singular} of ${cap(owner)}.`,
        fixPrompt:
          `My backend returns one user's saved response to a different user who sends the same idempotency key. A test created ${an(singular)} as one user with the ${keyName(resource)}, then sent the same request and key as a second user. The second user got the first user's ${singular} back.\n\n` +
          'The key store uses the key alone as its lookup. Make the lookup the user id together with the key, with the user id taken from the verified session. Two users who send the same key must get two separate entries.',
      }
    }
    return { verdict: 'pass', facts, summary: `${story} ${cap(other)} ${theirId ? `got a new ${singular} of their own` : `was refused with ${theirs.response?.status ?? 'no answer'}`}, and saw nothing of ${cap(owner)}.` }
  },
}
