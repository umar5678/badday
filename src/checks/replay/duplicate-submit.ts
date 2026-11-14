// Sends 20 copies of one create request, with one idempotency key, at the same instant.
// A correct backend creates 1 record.
import { cap, createReq, idOf, needsKeyedCreate, newRecords, ok, snapshot } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const COPIES = 20

export const duplicateSubmit: Check = {
  name: 'duplicate-submit',
  pack: 'replay',
  creates: COPIES,
  promise: 'A customer who double-clicks "Pay" is charged once.',
  consequence: 'A customer who double-clicks "Pay" is charged twice.',
  question: 'if a double-click charges a customer twice',

  needs: needsKeyedCreate,

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { name, singular } = resource
    const header = resource.idempotencyHeader!
    const before = await snapshot(ctx, owner)

    const req = createReq(ctx, owner, { headers: { [header]: ctx.marker + '-dup' } })
    const sent = await client.burst(Array.from({ length: COPIES }, () => ({ ...req })))

    const accepted = sent.filter(ok)
    const returned = new Set<string>()
    for (const exchange of sent) {
      const status = exchange.response?.status
      const id = ok(exchange) ? idOf(ctx, exchange.response!.body) : null
      if (id) {
        exchange.note = returned.size === 0 ? `created ${id}` : returned.has(id) ? `returned ${id} again` : `created ${id}, a new ${singular}`
        returned.add(id)
      } else if (status) exchange.note = `refused with ${status}`
    }

    const created = await newRecords(ctx, owner, before, returned)

    const copies = `We sent the same ${singular} ${COPIES} times at once, with one idempotency key.`
    const facts = [{ label: `${cap(name)} created by ${COPIES} copies of one request`, expected: '1', actual: String(created.length) }]

    if (!accepted.length) {
      const statuses = [...new Set(sent.map(x => x.response?.status ?? 'no response'))].join(', ')
      return { verdict: 'warning', facts, summary: `${copies} Your app accepted none of them (${statuses}), so this check proves nothing. Check the create route and its body in the config.` }
    }
    if (created.length > 1) {
      const { method, path } = resource.create!
      return {
        verdict: 'fail', facts,
        summary: `${copies} Your app created ${created.length} ${name}.`,
        fixPrompt:
          `My backend creates duplicate ${name} when the same request arrives more than once at the same time. A test sent ${method} ${path} ${COPIES} times in the same instant with the same ${header} header, and the backend created ${created.length} ${name}. It must create 1 ${singular} and return that ${singular} to all ${COPIES} requests.\n\n` +
          `The likely cause is a check-then-insert race. The code looks up the key, finds nothing, then inserts, and all ${COPIES} requests pass the lookup before any insert lands.\n\n` +
          `Store the idempotency key in a column with a unique constraint, and insert the key and the ${singular} in one transaction. When the insert hits the constraint, read the stored ${singular} and return it with the original status code. Do not use an in-memory lock, because that fails as soon as two server processes run.`,
      }
    }
    if (created.length === 0) {
      return { verdict: 'warning', facts, summary: `${copies} Your app answered with success, and no new ${singular} shows in the list. badday cannot tell what happened.` }
    }
    const crashed = sent.filter(x => !x.response || x.response.status >= 500).length
    if (crashed) {
      return { verdict: 'warning', facts, title: 'A double-click creates one order, and some of the copies get a server error.', summary: `${copies} Your app created 1 ${singular}, and ${crashed} of the copies got a server error or no answer.` }
    }
    if (returned.size > 1) {
      return { verdict: 'warning', facts, summary: `${copies} The list shows 1 new ${singular}, and the responses name ${returned.size} different ids. badday cannot tell what happened.` }
    }
    const refused = COPIES - accepted.length
    return {
      verdict: 'pass', facts,
      summary: refused
        ? `${copies} Your app created 1 ${singular}. ${accepted.length} copies got it back and ${refused} were refused.`
        : `${copies} Your app created 1 ${singular}, and all ${COPIES} responses name it.`,
    }
  },
}
