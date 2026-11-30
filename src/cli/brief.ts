// The brief that `badday init --agent` prints. It is written for a coding agent, in the
// order the agent needs it. The field table comes from the config schema, so the two cannot drift.
import { configSchema } from '../engine/schema.ts'
import type { Schema } from '../engine/schema.ts'

function fields(schema: Schema, at: string, out: string[]): string[] {
  for (const alt of schema.oneOf ?? []) if (alt.type === 'object') fields(alt, at, out)
  if (schema.type === 'array' && schema.items) fields(schema.items, at + '[]', out)
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    if (key === '$schema') continue
    const path = at ? `${at}.${key}` : key
    const required = schema.required?.includes(key) ? 'required' : 'optional'
    const type = child.enum ? child.enum.map(v => `"${v}"`).join(' | ') : child.type ?? child.oneOf?.map(s => s.type).join(' | ')
    out.push(`- \`${path}\` (${type}, ${required}). ${child.description ?? ''}`)
    fields(child, path, out)
  }
  if (typeof schema.additionalProperties === 'object' && schema.additionalProperties.type === 'object') fields(schema.additionalProperties, at + '.<name>', out)
  return out
}

export const EXAMPLE = {
  baseUrl: 'http://localhost:3000',
  actors: {
    alice: { headers: { Authorization: 'Bearer <token of test user 1>' } },
    bob: { headers: { Authorization: 'Bearer <token of test user 2>' } },
  },
  resources: [{
    name: 'orders',
    create: { method: 'POST', path: '/orders', body: { item: 'pizza', qty: 1 } },
    get: '/orders/:id',
    list: { path: '/orders', limitParam: 'limit' },
    update: { method: 'PATCH', path: '/orders/:id', body: { qty: 2 } },
    remove: { method: 'DELETE', path: '/orders/:id' },
    idempotencyHeader: 'Idempotency-Key',
    protectedFields: ['userId', 'total', 'status'],
    markerField: 'note',
  }],
}

export function agentBrief(): string {
  return `# badday, a brief for a coding agent

badday tests a running HTTP backend for broken promises: duplicate charges, replayed webhooks, data of one user shown to another, and crashes on bad input. It sends real requests and never reads the code of the backend. You write one file, \`badday.config.json\`. badday does the rest.

If a person can use the app in a browser or an API client, \`npx badday record --target <address>\` writes the config from their traffic, and you can skip to step 3. Read the config it wrote and correct what it lists as open.

## The loop

1. Find the routes and the authentication of the backend in this repository.
2. Write \`badday.config.json\` in the project root.
3. Run \`npx badday validate\`. Each problem it prints has a path, a problem and a fix. Correct the file and run the command again, until it prints no problem.
4. Start the backend, if it does not run.
5. Run \`npx badday run --json\`.
6. Show the person the path in \`report\`. That file is the HTML report, with every request, every response and the standards tabs. Show the title of each check with the verdict \`fail\`, and the summary of each check with the verdict \`not-configured\`.
7. Ask the person which failures to fix. Do not change the backend before the person answers.
8. For each failure that the person picks, read its \`summary\`, \`facts\` and \`fixPrompt\`. Fix the backend, not the config. Run step 5 again.

## Where to look

- Routes. Look in the router files, the controllers, and an OpenAPI file if one exists. For each resource, find the route that creates a record, the route that reads one record by id, the route that lists records, the route that updates and the route that deletes.
- Authentication. Find how a request proves who sends it: a bearer token, a cookie or an API key header.
- Test users. badday needs the credentials of two different users. Look in seed scripts, test fixtures and \`.env.example\`. If the repository has none, create two users through the signup route of the running backend.
- Webhooks. Find the route that receives events, the code that verifies the signature, and the name of the secret.

Do not guess a value. If the repository does not show a value, ask the person.

## The config

A small example:

\`\`\`json
${JSON.stringify(EXAMPLE, null, 2)}
\`\`\`

Every field:

${fields(configSchema, '', []).join('\n')}

\`npx badday schema\` prints the same as a JSON Schema.

Rules for a config that tests the most:

- Give two actors. With one actor, the access checks report "not tested".
- Give \`remove\`, so badday can delete the records it creates.
- Give \`list\` with \`limitParam\`, so badday can count records and ask for small pages.
- Give \`markerField\` if the create body has a free-text field.
- Leave out what the backend does not have. A check whose input is missing reports "not tested". It never reports a pass.

Describe the backend as it is. Read one real create response and one real list response before you write the config:

- If request and response bodies wrap the record, as \`{ "article": { ... } }\`, set \`envelope\` to that field. If only responses wrap it, under \`data\` or the name of the resource, set nothing. badday finds it.
- If records are looked up by a slug or a name and not an id, set \`idField\` to that field. If the client picks that name, set \`markerField\` to the same field.
- If the list pages by page number or offset, set \`list.pageParam\` or \`list.offsetParam\`. If it takes no page size at all, leave \`limitParam\` out.
- If a read route is public or shared by design, such as a blog feed, name it in \`public\` or \`shared\`. Without that, badday reports it as a leak.
- Set \`idempotencyHeader\` or \`idempotencyField\` only if the code reads one. Most backends have neither, and the replay checks then report "not tested".
- If tokens expire or come from a login route, write \`badday.config.mjs\` in place of the JSON file. It can log in with \`fetch\` and top-level \`await\`, then \`export default\` the config. \`npx badday validate\` reads it the same way.

## The result of \`run --json\`

One JSON document on stdout. It holds no requests and no responses, so you can read all of it. \`--json-full\` adds them, under \`evidence.exchanges\`, with credentials replaced by \`[redacted]\`. \`report\` is the absolute path of the HTML report that the run wrote, \`badday-report.html\` in the current folder if \`--html <file>\` is absent. \`report\` is \`null\` if you pass \`--no-html\`. \`checks\` is a list. Each check has:

- \`id\` and \`pack\`
- \`verdict\`: \`pass\`, \`fail\`, \`warning\` or \`not-configured\`
- \`title\`: the result in one sentence
- \`summary\`: what badday sent and what the backend did
- \`facts\`: what a correct backend does, against what this one did
- \`fixPrompt\`: on a failure, the defect and the standard remedy

\`counts\` gives the number of checks for each verdict. A \`warning\` means that badday could not tell. One cause is a rate limit: if the backend answers 429, raise the limit for the test run.

A \`not-configured\` check did not run. Its \`summary\` says what to add to the config.

## Exit codes

- 0: no check failed.
- 1: one check or more failed.
- 2: badday could not run. The config is not valid, or nothing answers at \`baseUrl\`. The message on stderr names the fix.

## Safety

- badday creates records and sends hostile input. Run it against a local or a test backend.
- badday refuses a host that is not local. The flag \`--i-own-this-server <hostname>\` lifts that. Use it only if the person tells you to.
- Before it starts, badday prints the most records it can create. If the config has \`remove\`, badday deletes what it created.

## Other commands

- \`npx badday list\` prints every check with the promise it tests.
- \`npx badday run --only replay,cross-user-read\` runs some packs or checks. \`--skip\` leaves some out.
- \`npx badday run --detail\` prints the requests of each failure in the terminal.
- \`npx badday init --from <OpenAPI file or URL>\` drafts a config from an OpenAPI description in JSON. Check the draft before you use it.
- \`npx badday demo\` runs every check against a small bundled shop that has every defect.
`
}

/** The short text a person pastes into an AI coding tool. */
export const PASTE_PROMPT = `Set up badday for this project. Run "npx badday init --agent" and follow the brief it prints. Write badday.config.json in the project root, then run "npx badday validate" until it reports no problem. Do not guess a route or a token. Ask me if the repository does not show one. When the config is valid, tell me to run "npx badday".`
