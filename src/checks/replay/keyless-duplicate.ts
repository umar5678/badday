// Sends 2 identical create requests with no idempotency key, 50 ms apart.
// The config says if those are two legal records. If it does not say, the result is a warning.
import { cap, createReq, idOf, newRecords, ok, sleep, snapshot } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const GAP_MS = 50

export const keylessDuplicate: Check = {
  name: 'keyless-duplicate',
  pack: 'replay',
  creates: 2,
  promise: 'Two identical orders with no key, moments apart, are handled as your config says.',
  consequence: 'A request that is sent twice with no key creates two orders, and your config says duplicates are not allowed.',
  question: 'if two identical requests with no key create two records',

  needs(resource) {
    return resource.create ? null : `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  },

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { name, singular } = resource
    const before = await snapshot(ctx, owner)
    const req = createReq(ctx, owner)

    const firstSent = client.send({ ...req })
    await sleep(GAP_MS)
    const sent = [await firstSent, await client.send({ ...req })]
    const ids = sent.map(x => ok(x) ? idOf(ctx, x.response!.body) : null)
    sent.forEach((x, i) => {
      x.note = !ok(x) ? `refused with ${x.response?.status ?? 'no answer'}` : i && ids[1] === ids[0] ? `returned ${ids[1]} again` : `created ${ids[i]}`
    })

    const created = await newRecords(ctx, owner, before, ids)
    const story = `We sent 2 identical ${name} ${GAP_MS} ms apart with no idempotency key.`
    const rule = resource.duplicates
    const facts = [{
      label: `${cap(name)} created by 2 identical requests with no key`,
      expected: rule === 'forbidden' ? '1' : rule === 'allowed' ? '1 or 2' : 'the config does not say',
      actual: String(created.length),
    }]

    if (!sent.some(ok)) return { verdict: 'warning', facts, summary: `${story} Your app refused both, so this check proves nothing.` }
    if (created.length < 2) return { verdict: 'pass', facts, title: 'Two identical orders with no key, moments apart, create one order.', summary: `${story} Your app created ${created.length}.` }
    if (rule === 'allowed') return { verdict: 'pass', facts, summary: `${story} Your app created 2, and your config says duplicates are legal.` }
    if (rule === 'forbidden') {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app created 2.`,
        fixPrompt:
          `My backend creates two ${name} when a client sends the same request twice within ${GAP_MS} ms and sends no idempotency key. Duplicates are not legal for ${name}.\n\n` +
          `Reject or merge a repeat on the server. Either require an idempotency key on ${resource.create!.method} ${resource.create!.path} and answer 400 when it is missing, or treat the same body from the same user within a few seconds as a retry and return the first ${singular}.`,
      }
    }
    return {
      verdict: 'warning', facts,
      title: 'Two identical orders with no key both went through.',
      summary: `${story} Your app created 2. That is right if a customer can order the same thing twice, and wrong if the second request was a retry. Set duplicates to "allowed" or "forbidden" for ${name} in the config, and this becomes a pass or a fail.`,
    }
  },
}
