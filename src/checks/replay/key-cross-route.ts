// Uses the key of a create request on the update route of a different record.
// A correct backend does not answer the update with the saved response of the create.
import { createReq, idOf, needsKeyedCreate, newRecords, ok, snapshot } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const keyCrossRoute: Check = {
  name: 'key-cross-route',
  pack: 'replay',
  creates: 2,
  promise: 'A key used on one route means nothing on another.',
  consequence: 'An update can come back with the saved answer of an older, unrelated request, and change nothing.',
  question: 'if a key from one route leaks into another',

  needs(resource) {
    const reason = needsKeyedCreate(resource)
    if (reason) return reason
    if (!resource.update) return `This check sends the key to a second route. Give the ${resource.name} resource an update route and it runs.`
    return null
  },

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { singular } = resource
    const update = resource.update!
    const before = await snapshot(ctx, owner)
    const headers = { [resource.idempotencyHeader!]: ctx.marker + '-route' }

    const keyed = await client.send(createReq(ctx, owner, { headers }))
    const keyedId = ok(keyed) ? idOf(ctx, keyed.response!.body) : null
    keyed.note = keyedId ? `created ${keyedId} with the key` : 'the keyed create'
    const plain = await client.send(createReq(ctx, owner))
    const plainId = ok(plain) ? idOf(ctx, plain.response!.body) : null
    plain.note = plainId ? `created ${plainId} with no key` : 'the second create'

    await newRecords(ctx, owner, before, [keyedId, plainId])
    if (!keyedId || !plainId) return { verdict: 'warning', summary: 'Your app refused a create request, so this check proves nothing.' }

    const patch = await client.send({ actor: owner, method: update.method, path: update.path.replace(':id', encodeURIComponent(plainId)), body: update.body ?? {}, headers })
    const answeredId = ok(patch) ? idOf(ctx, patch.response!.body) : null
    const leaked = answeredId === keyedId
    patch.note = leaked ? `answered with ${keyedId}, the saved response of the create` : `answered ${patch.response?.status ?? 'nothing'}`

    const story = `We created one ${singular} with a key, then sent that key with an update of a different ${singular}.`
    const facts = [{ label: 'The record in the answer to the update', expected: plainId, actual: answeredId ?? String(patch.response?.status ?? 'no answer') }]
    if (leaked) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered the update with the first ${singular}.`,
        fixPrompt:
          `My backend shares idempotency keys across routes. A test sent ${resource.create!.method} ${resource.create!.path} with a ${resource.idempotencyHeader} header, then sent ${update.method} ${update.path} for a different ${singular} with the same key. The backend answered the update with the saved response of the create.\n\n` +
          'Make the key lookup the user id, the HTTP method and the route together with the key. A key saved for one route must never match a request to another route.',
      }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app did not return the first ${singular}.` }
  },
}
