// Asks for the list with limit=-1, limit=0 and limit=abc.
// A correct backend answers 400 or falls back to its default, and never answers 500.
import { crashed, listPath, needsList, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const VALUES = ['-1', '0', 'abc']

export const limitInvalid: Check = {
  name: 'limit-invalid',
  pack: 'input',
  creates: 0,
  promise: 'A limit of -1, 0 or abc does not crash the list.',
  consequence: 'A page size that is not a sensible number crashes your list route.',
  question: 'if a bad page size crashes the list',

  needs(resource) {
    const reason = needsList(resource)
    if (reason) return reason
    return resource.list!.limitParam ? null : `Your config names no limit parameter for the ${resource.name} list. Add list.limitParam, such as "limit", and this check runs.`
  },

  async run(ctx) {
    const spec = ctx.resource.list!
    const param = spec.limitParam!
    const sent = []
    for (const value of VALUES) sent.push(await ctx.client.send({ actor: ctx.owner, method: 'GET', path: listPath(spec, { [param]: value }), note: `${param}=${value}` }))

    const answers = sent.map((x, i) => `${param}=${VALUES[i]} got ${statusOf(x)}`).join(', ')
    const bad = sent.filter(crashed)
    const facts = sent.map((x, i) => ({ label: `The answer to ${param}=${VALUES[i]}`, expected: '400, or a normal page', actual: statusOf(x) }))
    if (bad.length) {
      return {
        verdict: 'fail', facts,
        summary: `We asked for the list with three bad page sizes: ${answers}.`,
        fixPrompt: `My list route GET ${spec.path} crashes on a bad ${param} parameter. A test sent ${VALUES.map(v => param + '=' + v).join(', ')} and got: ${answers}. None of them may answer 500.\n\nParse ${param} as a whole number before any other work. If it is not a whole number above 0, answer 400 with a short message, or use the default page size.`,
      }
    }
    return { verdict: 'pass', facts, summary: `We asked for the list with three bad page sizes: ${answers}.` }
  },
}
