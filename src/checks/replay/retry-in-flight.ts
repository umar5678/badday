// Starts a slow create request and sends its retry while the first one still runs.
// A correct backend answers 409 or waits, and creates 1 record.
import { cap, createReq, idOf, newRecords, ok, sleep, snapshot } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'
import { needsSlowCreate } from './abandoned-retry.ts'

export const retryInFlight: Check = {
  name: 'retry-in-flight',
  pack: 'replay',
  creates: 2,
  promise: 'A retry that arrives while the first request still runs creates no second order.',
  consequence: 'An impatient retry, sent while the first request still runs, charges the customer twice.',
  question: 'if a retry during a running request charges a customer twice',
  needs: needsSlowCreate,

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { name, singular } = resource
    const slow = resource.create!.slow!
    const gap = Math.round(slow.ms / 3)
    const before = await snapshot(ctx, owner)
    const req = createReq(ctx, owner, { headers: { [resource.idempotencyHeader!]: ctx.marker + '-flight' } })
    req.body = { ...(req.body as object), ...slow.body }

    const running = client.send({ ...req })
    await sleep(gap)
    const sent = [await client.send({ ...req }), await running].reverse()
    const ids = sent.map(x => ok(x) ? idOf(ctx, x.response!.body) : null)
    sent.forEach((x, i) => {
      const who = i ? 'the retry' : 'the first request'
      x.note = ok(x) ? `${who} got ${ids[i]}` : `${who} was refused with ${x.response?.status ?? 'no answer'}`
    })

    const created = await newRecords(ctx, owner, before, ids)
    const story = `We sent a create request and, ${gap} ms later while it still ran, the same request with the same key.`
    const facts = [{ label: `${cap(name)} created by a request and its early retry`, expected: '1', actual: String(created.length) }]

    if (created.length > 1) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app created ${created.length} ${name}.`,
        fixPrompt:
          `My backend creates a second ${singular} when a retry arrives while the first request is still running. A test sent ${resource.create!.method} ${resource.create!.path} with a ${resource.idempotencyHeader} header and sent it again ${gap} ms later with the same key. The backend created ${created.length} ${name}. It must create 1.\n\n` +
          'The key is saved only after the work is done, so the retry finds no key. Insert the key first, in a column with a unique constraint, with the state "in progress". A second request that hits the constraint must answer 409, or wait for the first one and return its response.',
      }
    }
    if (created.length === 0) return { verdict: 'warning', facts, summary: `${story} No new ${singular} shows in the list. badday cannot tell what happened.` }
    if (sent.some(x => !x.response || x.response.status >= 500)) return { verdict: 'warning', facts, title: 'A retry during a running request gets a server error.', summary: `${story} Your app created 1 ${singular}, and one of the two requests got a server error or no answer.` }
    return { verdict: 'pass', facts, summary: `${story} Your app created 1 ${singular}. The retry got ${sent[1].response!.status}.` }
  },
}
