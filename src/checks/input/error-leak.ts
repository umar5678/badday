// Provokes errors of its own, then reads every error response for a stack trace, SQL text or a file path.
import { randomBytes } from 'node:crypto'
import { listPath, ok } from '../../engine/resource.ts'
import type { Check, Req } from '../../engine/types.ts'

const LEAKS: [string, RegExp][] = [
  ['a stack trace', /\bat [\w$.<> ]+ \(?[^\s()]+:\d+:\d+\)?|Traceback \(most recent call last\)|\.(java|kt|go|rb|php|cs):\d+\b|goroutine \d+ \[/],
  ['a file path', /(?:\/(?:home|usr|var|app|srv|opt|workspace|Users)\/[\w.@-]+\/[\w./@-]+)|(?:[A-Z]:\\\\?[\w.-]+\\\\?[\w\\.-]+)|node_modules\//],
  ['SQL text', /\b(?:SELECT\b.{1,200}\bFROM|INSERT INTO|UPDATE\b.{1,100}\bSET|DELETE FROM)\b|syntax error at or near|SQLSTATE|ORA-\d{5}|sqlite3?\.|psycopg|PG::/i],
]

export const errorLeak: Check = {
  name: 'error-leak',
  pack: 'input',
  creates: 0,
  promise: 'Error responses carry no stack trace, SQL or file path.',
  consequence: 'Your error responses show the inside of your server, such as stack traces and file paths, to anyone who sends a bad request.',
  question: 'if error responses show the inside of your server',

  needs(resource) {
    return resource.create || resource.list ? null : `Your config gives the ${resource.name} resource no create route and no list route, so badday has nothing to provoke an error with.`
  },

  async run(ctx) {
    const { create, list, get } = ctx.resource
    const actor = ctx.owner
    const probes: Req[] = []
    if (create) {
      probes.push(
        { actor, method: create.method, path: create.path, rawBody: '{"cut": ', headers: { 'Content-Type': 'application/json' }, note: 'broken JSON' },
        { actor, method: create.method, path: create.path, rawBody: '[]', headers: { 'Content-Type': 'application/json' }, note: 'an array where an object belongs' },
        { actor, method: create.method, path: create.path, body: Object.fromEntries(Object.keys(create.body ?? {}).map(k => [k, { nested: [null] }])), note: 'every field with the wrong type' },
      )
    }
    if (list) {
      probes.push({ actor, method: 'GET', path: listPath(list, { [list.cursorParam ?? 'cursor']: randomBytes(18).toString('base64url') }), note: 'a cursor of random bytes' })
      if (list.limitParam) probes.push({ actor, method: 'GET', path: listPath(list, { [list.limitParam]: 'abc' }), note: 'a page size that is not a number' })
    }
    if (get) probes.push({ actor, method: 'GET', path: get.replace(':id', "%27%22%3B--%00"), note: 'an id made of quote characters' })

    const found: string[] = []
    let errors = 0
    let leaking = 0
    for (const probe of probes) {
      const sent = await ctx.client.send(probe)
      if (!sent.response || ok(sent)) continue
      errors++
      const kinds = LEAKS.filter(([, pattern]) => pattern.test(sent.response!.text)).map(([kind]) => kind)
      if (kinds.length) { sent.note += `. The ${sent.response.status} response holds ${kinds.join(' and ')}`; found.push(...kinds); leaking++ }
    }

    const kinds = [...new Set(found)]
    const facts = [{ label: `Error responses that show server internals, of ${errors}`, expected: '0', actual: String(leaking) }]
    if (!errors) return { verdict: 'warning', facts, summary: `We sent ${probes.length} bad requests and your app answered none of them with an error, so there was no error response to read.` }
    if (kinds.length) {
      return {
        verdict: 'fail', facts,
        summary: `We sent ${probes.length} bad requests and read the ${errors} error responses. They hold ${kinds.join(' and ')}.`,
        fixPrompt: `My backend sends internal details to the client in its error responses. A test sent ${probes.length} bad requests, and the error responses held ${kinds.join(' and ')}.\n\nAdd one error handler that every route passes through. It logs the full error on the server and sends the client a short fixed message with a status code, and an error id to quote in a support request. Turn off the debug or development error page of the framework in production.`,
      }
    }
    return { verdict: 'pass', facts, summary: `We sent ${probes.length} bad requests and read the ${errors} error responses. None held a stack trace, SQL text or a file path.` }
  },
}
