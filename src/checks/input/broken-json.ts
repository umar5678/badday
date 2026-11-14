// Sends a create request whose body is not valid JSON. A correct backend answers 400, not 500.
import { crashed, idOf, ok, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

export const brokenJson: Check = {
  name: 'broken-json',
  pack: 'input',
  creates: 0,
  promise: 'Broken JSON gets a 400, not a 500.',
  consequence: 'A request with broken JSON crashes the route with a server error.',
  question: 'if broken JSON crashes a route',

  needs(resource) {
    return resource.create ? null : `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  },

  async run(ctx) {
    const { create } = ctx.resource
    const raw = JSON.stringify(create!.body ?? {}).slice(0, -1) + ', "cut": '
    const sent = await ctx.client.send({ actor: ctx.owner, method: create!.method, path: create!.path, rawBody: raw, headers: { 'Content-Type': 'application/json' }, note: 'a JSON body that breaks off in the middle' })
    const id = ok(sent) ? idOf(ctx, sent.response!.body) : null
    if (id) ctx.track(ctx.owner, id)

    const facts = [{ label: 'The answer to broken JSON', expected: '400', actual: statusOf(sent) }]
    const story = 'We sent a create request whose JSON breaks off in the middle.'
    if (crashed(sent)) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app answered ${statusOf(sent)}.`,
        fixPrompt: `My backend answers ${statusOf(sent)} when a request body is not valid JSON. A test sent ${create!.method} ${create!.path} with a body that breaks off in the middle. It must answer 400.\n\nCatch the parse error of the body, in the body parser or in an error handler that runs for every route, and answer 400 with a short message. A 500 must mean a fault in the server, never a fault in the request.`,
      }
    }
    if (ok(sent)) return { verdict: 'warning', facts, title: 'Broken JSON is accepted as if it were a valid request.', summary: `${story} Your app answered ${statusOf(sent)}. badday cannot tell what it stored.` }
    return { verdict: 'pass', facts, summary: `${story} Your app answered ${statusOf(sent)}.` }
  },
}
