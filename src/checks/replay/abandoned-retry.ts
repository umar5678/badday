// Starts a slow create request, cuts the connection while it runs, waits for the backend to
// finish, then sends the request again. A correct backend creates 1 record.
import { cap, createReq, idOf, needsKeyedCreate, newRecords, ok, sleep, snapshot } from '../../engine/resource.ts'
import type { Check, Resource } from '../../engine/types.ts'

export function needsSlowCreate(resource: Resource): string | null {
  const reason = needsKeyedCreate(resource)
  if (reason) return reason
  if (!resource.create!.slow) {
    return `badday has to cut in while a create request runs, and it cannot tell how to make yours slow. Give the create route of ${resource.name} a slow body, with the time it takes.`
  }
  return null
}

export const abandonedRetry: Check = {
  name: 'abandoned-retry',
  pack: 'replay',
  creates: 2,
  promise: 'A customer whose connection drops mid-payment and who tries again is charged once.',
  consequence: 'A customer whose connection drops mid-payment and who tries again is charged twice.',
  question: 'if a dropped connection and a retry charge a customer twice',
  needs: needsSlowCreate,

  async run(ctx) {
    const { resource, owner, client } = ctx
    const { name, singular } = resource
    const slow = resource.create!.slow!
    const cutAt = Math.round(slow.ms / 3)
    const before = await snapshot(ctx, owner)
    const req = createReq(ctx, owner, { headers: { [resource.idempotencyHeader!]: ctx.marker + '-dropped' } })
    req.body = { ...(req.body as object), ...slow.body }

    const dropped = await client.send({ ...req, abortAfterMs: cutAt })
    if (dropped.response) {
      return { verdict: 'warning', summary: `Your app answered the slow create request in under ${cutAt} ms, before badday could cut the connection. Correct the slow body or its time in the config.` }
    }
    // Let the backend finish the request nobody waits for.
    await sleep(slow.ms + 150)
    const retry = await client.send({ ...req })
    const retryId = ok(retry) ? idOf(ctx, retry.response!.body) : null
    retry.note = retryId ? `the retry got ${retryId}` : `the retry was refused with ${retry.response?.status ?? 'no answer'}`

    const created = await newRecords(ctx, owner, before, [retryId])
    const story = `We cut the connection ${cutAt} ms into a create request, let your app finish, and sent the request again with the same key.`
    const facts = [{ label: `${cap(name)} created by a dropped request and its retry`, expected: '1', actual: String(created.length) }]

    if (created.length > 1) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app created ${created.length} ${name}.`,
        fixPrompt:
          `My backend creates a second ${singular} when a client disconnects during a request and then retries. A test sent ${resource.create!.method} ${resource.create!.path} with a ${resource.idempotencyHeader} header, closed the connection while the request ran, and sent it again with the same key. The backend created ${created.length} ${name}. It must create 1.\n\n` +
          `The first request still finished its insert after the client left, and its key was never saved. Save the key in the same transaction as the ${singular}, before any slow work and before the response is written. Do not tie the save to a successful response.`,
      }
    }
    if (created.length === 0) return { verdict: 'warning', facts, summary: `${story} No new ${singular} shows in the list. badday cannot tell what happened.` }
    if (!ok(retry)) return { verdict: 'warning', facts, title: 'A retry after a dropped connection gets an error, though the payment went through.', summary: `${story} Your app created 1 ${singular} and answered the retry with ${retry.response?.status ?? 'no answer'}.` }
    return { verdict: 'pass', facts, summary: `${story} 1 ${singular} exists.` }
  },
}
