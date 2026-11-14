// Sends a create request with a 10 MB body. A correct backend answers 413 and stays up.
import { createReq, crashed, idOf, ok, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const SIZE = 10 * 1024 * 1024

export const bodyTooLarge: Check = {
  name: 'body-too-large',
  pack: 'input',
  creates: 2,
  promise: 'A 10 MB body is refused, and the server stays up.',
  consequence: 'Your app reads a 10 MB request body into memory, so a few large requests can take it down.',
  question: 'if a 10 MB body is accepted',

  needs(resource) {
    return resource.create ? null : `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  },

  async run(ctx) {
    const { resource, owner, client } = ctx
    const big = createReq(ctx, owner, { note: 'a create request with 10 MB of padding', timeoutMs: 30_000 })
    big.rawBody = JSON.stringify({ ...(big.body as object), padding: 'x'.repeat(SIZE) })
    delete big.body
    const sent = await client.send(big)
    const bigId = ok(sent) ? idOf(ctx, sent.response!.body) : null
    if (bigId) ctx.track(owner, bigId)

    const after = await client.send(createReq(ctx, owner, { note: 'a normal request, to see if the server is still up' }))
    const afterId = ok(after) ? idOf(ctx, after.response!.body) : null
    if (afterId) ctx.track(owner, afterId)

    const facts = [
      { label: 'The answer to a 10 MB body', expected: '413', actual: statusOf(sent) },
      { label: 'A normal request afterwards', expected: 'works', actual: ok(after) ? 'works' : statusOf(after) },
    ]
    const remedy = `Set a limit on the request body, at the web server or in the body parser, and answer 413 above it. Pick the limit from the largest body a real client sends to ${resource.create!.method} ${resource.create!.path}, with some room. 100 kB is plenty for most JSON routes.`
    if (!ok(after)) {
      return { verdict: 'fail', facts, title: 'One 10 MB request stops your app from answering.', summary: `We sent a create request with a 10 MB body. Your app answered ${statusOf(sent)}, and a normal request right after it got ${statusOf(after)}.`, fixPrompt: `My backend stops answering after one request with a 10 MB body.\n\n${remedy}` }
    }
    if (!sent.response && !/no response in/.test(sent.error ?? '')) {
      return { verdict: 'pass', facts, summary: 'We sent a create request with a 10 MB body. Your app closed the connection without reading it, and a normal request right after it worked. An answer of 413 tells the client more.' }
    }
    if (ok(sent) || crashed(sent)) {
      return {
        verdict: 'fail', facts,
        summary: `We sent a create request with a 10 MB body. Your app ${ok(sent) ? `accepted it with ${statusOf(sent)}` : `read all of it and answered ${statusOf(sent)}`}.`,
        fixPrompt: `My backend accepts a request body of any size. A test sent ${resource.create!.method} ${resource.create!.path} with a 10 MB body and the backend answered ${statusOf(sent)}. It must answer 413 and keep none of the body in memory.\n\n${remedy}`,
      }
    }
    if (sent.response!.status !== 413) {
      return { verdict: 'pass', facts, title: 'A 10 MB body is refused, and the server stays up.', summary: `We sent a create request with a 10 MB body. Your app refused it with ${statusOf(sent)} and kept answering. 413 is the usual status for this.` }
    }
    return { verdict: 'pass', facts, summary: 'We sent a create request with a 10 MB body. Your app answered 413, and a normal request right after it worked.' }
  },
}
