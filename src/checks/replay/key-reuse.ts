// Sends a create request, then a different body under the same key.
// A correct backend refuses the second request and creates nothing.
import { cap, createdId, createReq, keyed, keyName, needsKeyedCreate, newRecords, ok, recordFields, snapshot, withFields } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const keyReuse: Check = {
  name: 'key-reuse',
  pack: 'replay',
  creates: 2,
  promise: 'A used key cannot carry a different order.',
  consequence: 'A customer who changes their order and submits again is told it worked, and gets the old order.',
  question: 'if a used key can carry a different order',

  needs(resource) {
    const reason = needsKeyedCreate(resource)
    if (reason) return reason
    if (!resource.markerField && !resource.update?.body) {
      return `badday needs a way to make a second, different ${resource.singular}. Name a markerField for ${resource.name}, or give the update route a body.`
    }
    return null
  },

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { name, singular } = resource
    const before = await snapshot(ctx, owner)
    const key = ctx.marker + '-reuse'

    const first = await client.send(keyed(resource, createReq(ctx, owner), key))
    const firstId = createdId(ctx, first)
    first.note = firstId ? `created ${firstId}` : 'the first request'
    // createReq stamps a new marker value, and the update body changes a real field if there is one.
    const changed = createReq(ctx, owner)
    changed.body = withFields(resource, changed.body as Record<string, unknown>, recordFields(resource, resource.update?.body))
    const second = await client.send(keyed(resource, changed, key))
    const secondId = createdId(ctx, second)
    second.note = !ok(second) ? `refused with ${second.response?.status ?? 'no answer'}`
      : secondId === firstId ? `answered ${second.response!.status} with ${firstId}, the first ${singular}` : `created ${secondId}, a new ${singular}`

    const created = await newRecords(ctx, owner, before, [firstId, secondId])
    const story = `We sent one ${singular}, then a different ${singular} under the same key.`
    const facts = [
      { label: 'The answer to a used key with a different body', expected: 'a 4xx refusal', actual: String(second.response?.status ?? 'no answer') },
      { label: `${cap(name)} created`, expected: '1', actual: String(created.length) },
    ]

    if (!ok(first)) return { verdict: 'warning', facts, summary: `Your app refused the first create request with ${first.response?.status ?? 'no answer'}, so this check proves nothing.` }
    if (ok(second)) {
      return {
        verdict: 'fail', facts,
        summary: secondId === firstId
          ? `${story} Your app answered ${second.response!.status} with the first ${singular}. The client believes its new ${singular} went through, and it did not.`
          : `${story} Your app created a second ${singular} under the used key.`,
        fixPrompt:
          `My backend accepts a reused idempotency key with a different request body. A test sent ${resource.create!.method} ${resource.create!.path} with the ${keyName(resource)}, then sent a different body with the same key. The backend answered ${second.response!.status}. It must refuse the second request with 422 and create nothing.\n\n` +
          'Store a hash of the request body next to the key. When a request arrives with a known key, compare the hashes. If they are equal, return the saved response. If they differ, answer 422 with a message that says the key was used with a different request.',
      }
    }
    if (!second.response || second.response.status >= 500) {
      return { verdict: 'warning', facts, title: 'A used key with a different order gets a server error.', summary: `${story} Your app answered ${second.response?.status ?? 'nothing'}. It created nothing new, and a 4xx with a clear message is the right answer.` }
    }
    if (created.length !== 1) return { verdict: 'warning', facts, summary: `${story} Your app refused the second one, and the list shows ${created.length} new ${name}. badday cannot tell what happened.` }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${second.response.status} and created nothing new.` }
  },
}
