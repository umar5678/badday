// Sends one create request, waits, and sends it again with the same key.
// A correct backend returns the first response again and creates nothing.
import { cap, createReq, idOf, needsKeyedCreate, newRecords, ok, sleep, snapshot } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const WAIT_MS = 1000

export const retryLater: Check = {
  name: 'retry-later',
  pack: 'replay',
  creates: 2,
  promise: 'A retry of a finished request gets the first answer back.',
  consequence: 'A customer whose app retries a payment a second later is charged again.',
  question: 'if a late retry charges a customer again',
  needs: needsKeyedCreate,

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { name, singular } = resource
    const before = await snapshot(ctx, owner)
    const req = createReq(ctx, owner, { headers: { [resource.idempotencyHeader!]: ctx.marker + '-later' } })

    const first = await client.send({ ...req })
    const firstId = ok(first) ? idOf(ctx, first.response!.body) : null
    first.note = firstId ? `created ${firstId}` : 'the first request'
    await sleep(WAIT_MS)
    const second = await client.send({ ...req })
    const secondId = ok(second) ? idOf(ctx, second.response!.body) : null
    second.note = !ok(second) ? `refused with ${second.response?.status ?? 'no answer'}`
      : secondId === firstId ? `returned ${secondId} again` : `created ${secondId}, a new ${singular}`

    const created = await newRecords(ctx, owner, before, [firstId, secondId])
    const story = `We sent one ${singular}, waited ${WAIT_MS / 1000} second and sent it again with the same key.`
    const facts = [{ label: `${cap(name)} created by one request and its retry`, expected: '1', actual: String(created.length) }]

    if (!ok(first)) return { verdict: 'warning', facts, summary: `Your app refused the first create request with ${first.response?.status ?? 'no answer'}, so this check proves nothing. Check the create route and its body in the config.` }
    if (created.length > 1) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app created ${created.length} ${name}.`,
        fixPrompt:
          `My backend creates a second ${singular} when a client retries a request that already finished. A test sent ${resource.create!.method} ${resource.create!.path} with a ${resource.idempotencyHeader} header, waited ${WAIT_MS / 1000} second and sent the same request with the same key. The backend created ${created.length} ${name}. It must create 1 and answer the retry with the first response.\n\n` +
          'The likely cause is a key store that forgets too soon, such as a cache with a short expiry, or a key that is never saved after the insert.\n\n' +
          `Save the key in the database in the same transaction as the ${singular}, with the response status and body. Keep keys for at least 24 hours. On a retry, look the key up first and return the saved response.`,
      }
    }
    if (!ok(second)) {
      return { verdict: 'warning', facts, title: 'A retry of a finished request gets an error, though the first request worked.', summary: `${story} Your app created 1 ${singular} and answered the retry with ${second.response?.status ?? 'no answer'}. A client that retries then reports a failure for a payment that went through.` }
    }
    if (created.length !== 1 || secondId !== firstId) {
      return { verdict: 'warning', facts, summary: `${story} The list shows ${created.length} new ${name} and the retry named ${secondId ?? 'no id'}, not ${firstId}. badday cannot tell what happened.` }
    }
    return { verdict: 'pass', facts, summary: `${story} 1 ${singular} exists, and both responses name it.` }
  },
}
