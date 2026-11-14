// Creates more records than the largest legal page, then asks for limit=100000.
// A correct backend caps the page.
import { cap, createMany, listPath, needsCursor, pageOf, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const DEFAULT_MAX = 100
const EXTRA = 20
const HUGE = '100000'

export const limitHuge: Check = {
  name: 'limit-huge',
  pack: 'input',
  creates: DEFAULT_MAX + EXTRA,
  promise: 'A request for a huge page gets a capped page.',
  consequence: 'One request can pull your whole table in a single response.',
  question: 'if one request can pull a whole table',

  needs(resource) {
    const reason = needsCursor(resource)
    if (reason) return reason
    return resource.list!.limitParam ? null : `Your config names no limit parameter for the ${resource.name} list. Add list.limitParam, such as "limit", and this check runs.`
  },

  async run(ctx) {
    const { resource, owner } = ctx
    const spec = resource.list!
    const max = spec.maxLimit ?? DEFAULT_MAX
    const count = max + EXTRA
    await createMany(ctx, owner, count)
    const sent = await ctx.client.send({ actor: owner, method: 'GET', path: listPath(spec, { [spec.limitParam!]: HUGE }) })
    const page = pageOf(sent, spec, resource.name)
    if (!page) return { verdict: 'warning', summary: `We created ${count} ${resource.name} and asked for ${spec.limitParam}=${HUGE}. Your app answered ${statusOf(sent)} with no list, so badday cannot tell if the page is capped.` }
    sent.note = `one page with ${page.rows.length} ${resource.name}`

    const story = `We created ${count} ${resource.name} and asked for ${spec.limitParam}=${HUGE}.`
    const facts = [{ label: `${cap(resource.name)} in one page`, expected: `${max} at most`, actual: String(page.rows.length) }]
    if (page.rows.length > max) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app returned ${page.rows.length} in one response.`,
        fixPrompt: `My list route GET ${spec.path} lets the client choose any page size. A test asked for ${spec.limitParam}=${HUGE} and the backend returned ${page.rows.length} ${resource.name} in one response. On a real table that is one slow query and one very large response per request, and anyone can send it.\n\nCap the page size on the server at ${max}. If the client asks for more, use ${max}. Keep returning the cursor of the next page, so a client can still read everything page by page.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app returned ${page.rows.length} in one page.` }
  },
}
