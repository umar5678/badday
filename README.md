# badday

[![test](https://github.com/umar5678/badday/actions/workflows/test.yml/badge.svg)](https://github.com/umar5678/badday/actions/workflows/test.yml) [![npm](https://img.shields.io/npm/v/badday)](https://www.npmjs.com/package/badday)

Give your backend a bad day before production does.

Find out if your backend double-charges, leaks another user's data or falls over on a bad request, before a customer does.

```
npx badday demo
```

That command starts a small shop backend with known defects, runs 31 checks against it and prints what broke. It needs no setup and takes about 4 seconds.

```
BROKEN      A customer who double-clicks "Pay" is charged twice.
            We sent the same order 20 times at once, with one idempotency key. Your app created
            20 orders.
```

Each run also writes `badday-report.html`, one file with every request, every response and a fix prompt for each failure. This is the report of `npx badday demo`:

![The badday report of the demo shop: 31 promises broken, 0 kept, one card per pack and one card per broken promise](https://raw.githubusercontent.com/umar5678/badday/main/docs/report.png)

## Hand it to your coding agent

Most people never type a badday command. Start your backend, then paste this into Claude Code, Cursor or any other coding agent:

```
Run `npx badday init --agent` and follow the brief it prints. Write badday.config.json
for this backend, run `npx badday validate` until it reports no problem, then run
`npx badday run --json` once. Show me the path of the report, the checks that failed,
and the checks that were not tested with what each one needs. Do not change any code
yet. I will tell you which failures to fix.
```

The agent reads your routes and auth, writes the config, runs the checks and shows you what broke. It changes your code only for the failures you pick, and fixes the backend, never the config. badday refuses any host that is not on your machine, so the agent cannot point it at production by accident.

If you use Claude Code, `npx badday init --skill` writes a skill to `.claude/skills/badday/`. After that, "test this backend with badday" is enough.

badday is a command-line tool. You point it at a running HTTP backend. It sends the traffic that breaks backends in production, then reports which promises the backend broke, with the requests and responses as evidence. It never reads your code, so it works against Express, Django, Rails, Go or anything else that speaks HTTP.

## What it checks

| Pack | Checks | It sends |
|---|---|---|
| Replay | 8 | The same request again: 20 copies at once, a late retry, a retry during a running request, a retry after a dropped connection, one user's key sent by another |
| Webhooks | 7 | One event delivered 3 times, 5 copies at once, a wrong signature, no signature, an old timestamp, a body changed after signing, an unknown event type |
| Pagination and input | 9 | Garbage and damaged cursors, another user's cursor, `limit=100000`, bad limits, a list walk while records arrive, a 10 MB body, broken JSON |
| Access | 7 | Every route with no credentials and with a made-up token, one user reading, changing, deleting and listing another user's records, fields only the server may set |

`npx badday list` prints every check with the promise it tests.

What runs depends on what your backend has. The access and input packs run against almost any backend: they need a create route and two test users. The replay pack needs an idempotency key that your backend reads, in a header or a body field. The webhook pack needs a signed webhook route and a list that shows what an event did. A pack your backend has nothing for reports "not tested", with the reason.

Each result is one of four verdicts: kept, broken, warning or not tested. A check that could not run is never counted as kept.

## Test your own app

Start your app on your machine, then pick the path that fits you.

### Let badday watch your app

```
npx badday record --target http://localhost:3000
```

This is the path that needs the least from you. badday starts a local proxy on port 4010 that passes everything on to your backend. Point your frontend or your API client at the proxy, then use your app as a first test user: log in, create one record, open it, change it, look at the list, delete one. Press Enter, do the same as a second user, and press Enter again.

badday writes `badday.config.json` from what it saw: the routes, the credentials of both users, the wrapper around a record, the field that holds the id, and the routes your app itself reads with no login. Then it sends a few test requests to your running backend to learn what a recording cannot show, such as the page size parameter of the list and how the list reaches a second page. It prints what it learned and what it could not work out.

```
npx badday run
```

If you cannot change where your frontend sends its requests, export a HAR file per user from the network tab of your browser:

```
npx badday record --har alice.har,bob.har
```

Browsers leave credentials out of a HAR file by default. In Chrome, turn on "Allow to generate HAR with sensitive data" in the DevTools settings first.

A recording cannot show three things, and badday does not guess them: if two identical records are legal (`duplicates`), how to make a request slow (`create.slow`), and if a list that shows one user the records of another is meant to (`shared`). It tells you when one of them matters.

### You built the app with an AI tool

```
npx badday
```

With no config in the folder, badday asks a few questions in plain words. It finds your app on the usual local ports, and looks for an API description at `/openapi.json`, `/swagger.json`, `/api-docs` and `/docs`. If it finds one, it writes the config from it and asks you for the token of a test user.

If your app publishes no API description, badday prints a short prompt to paste into Cursor, Claude Code or Lovable. Your AI tool then writes the config.

Each failure comes with a fix prompt: a paragraph that names the defect, the evidence and the standard remedy, written to paste back into your AI tool.

### You are a coding agent

```
npx badday init --agent
```

This prints a brief with the loop, the place to look for routes and auth, every config field and the shape of the output. The loop is short: write `badday.config.json`, run `npx badday validate` until it reports no problem, run `npx badday run --json`, show the person the report, and fix only the failures the person picks. `validate` names the path, the problem and the fix for each error.

`npx badday init --skill` writes the same procedure as a Claude Code skill to `.claude/skills/badday/SKILL.md`, so later sessions find it without a prompt.

### You are a developer

Write `badday.config.json`:

```json
{
  "baseUrl": "http://localhost:3000",
  "actors": {
    "alice": { "headers": { "Authorization": "Bearer alice-token" } },
    "bob": { "headers": { "Authorization": "Bearer bob-token" } }
  },
  "resources": [{
    "name": "orders",
    "create": { "method": "POST", "path": "/orders", "body": { "item": "pizza", "qty": 1 } },
    "get": "/orders/:id",
    "list": { "path": "/orders", "limitParam": "limit" },
    "update": { "method": "PATCH", "path": "/orders/:id", "body": { "qty": 2 } },
    "remove": { "method": "DELETE", "path": "/orders/:id" },
    "idempotencyHeader": "Idempotency-Key",
    "protectedFields": ["userId", "total", "status"],
    "markerField": "note"
  }],
  "webhooks": [{
    "path": "/webhooks/payment",
    "signing": { "scheme": "stripe", "secret": "whsec_test" },
    "event": { "type": "payment.succeeded", "data": { "orderId": "$orders.id" } },
    "effect": { "list": "/payments" }
  }]
}
```

One resource description drives 24 checks, and one webhook drives 7 more. You write no test code. The file can also be `badday.config.mjs` or, on Node 22.18 and later, `badday.config.ts`.

### Your backend does not look like that example

Few do. These fields describe the shapes real backends have:

| Your backend | Set |
|---|---|
| Wraps the record in requests and responses, as `{ "article": {...} }` | `envelope: "article"` |
| Wraps only responses, under `data` or the resource name | Nothing. badday finds the record |
| Finds records by a slug or a name, not an id | `idField: "slug"` |
| Answers a create with a message and no record | `markerField` on a text field. badday finds its record in the list. If the client picks the lookup name, set `idField` and `markerField` to the same field |
| Pages by page number or by offset | `list.pageParam` or `list.offsetParam` |
| Takes the idempotency key in the body | `idempotencyField: "transaction_id"` |
| Has a feed or a detail page that everyone may read | `public: ["list", "get"]`, or `shared` if it needs a login |
| Answers a webhook first and handles it in a queue | `effect.settleMs` |

A test user usually needs a login, and tokens expire. A `badday.config.mjs` can log in by itself on each run:

```js
const baseUrl = 'http://localhost:3000/api'

async function actor(email, password) {
  const res = await fetch(baseUrl + '/users/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: { email, password } }),
  })
  const { user } = await res.json()
  return { headers: { Authorization: 'Token ' + user.token } }
}

export default {
  baseUrl,
  actors: { alice: await actor('alice@example.test', 'pw-alice'), bob: await actor('bob@example.test', 'pw-bob') },
  resources: [{
    name: 'articles',
    envelope: 'article',
    idField: 'slug',
    markerField: 'title',
    create: { path: '/articles', body: { article: { title: 'test', description: 'test', body: 'test' } } },
    get: '/articles/:id',
    list: { path: '/articles', limitParam: 'limit', offsetParam: 'offset' },
    update: { method: 'PUT', path: '/articles/:id', body: { article: { body: 'changed' } } },
    remove: '/articles/:id',
    public: ['list', 'get'],
  }],
}
```

```
npx badday run                              # every check
npx badday run --only replay,cross-user-read
npx badday run --skip webhooks
npx badday run --detail                     # print the requests of each failure
npx badday run --json                       # verdicts, facts and fix prompts, for agents
npx badday run --json-full                  # the same with every request and response, for CI
npx badday init --from openapi.json         # draft a config from an OpenAPI file or URL
```

`run` also writes `badday-report.html`, one self-contained file with every request and response, and `--json` too. The JSON names the file in its `report` field. `--json` leaves the requests and responses out, so an agent can read the result in one go. They stay in the report and in `--json-full`. `--html <file>` writes it somewhere else, and `--no-html` turns it off.

Exit code 0 means no check failed, 1 means a check failed, and 2 means the config or the target was not usable.

## Safety

badday creates records and sends hostile input. It is built to be run against your own machine.

- It refuses any host that is not `localhost` or a private address. `--i-own-this-server <hostname>` lifts that, and you have to name the host.
- Before it starts, it prints the most records it can create.
- If a resource has a `remove` route, badday deletes what it created. If not, the report says how many records it left behind. It also counts the create requests that succeeded without naming a record, because badday cannot delete what those made.
- After each check, badday reads your list once. If your app has stopped answering, badday waits for it, and reports the stall against the check that caused it.
- It never runs a destructive request against a record it did not create.

Running badday against a server you do not own can be illegal. Do not do it.

## Standards

The HTML report has a tab for HIPAA, GDPR, PCI DSS, SOC 2 and the OWASP API Top 10. Each tab regroups the same results by the control they give evidence for.

Read those tabs for what they are. Most of each standard is about the organisation: contracts, training, backups, encryption of stored data. A tool that sends HTTP requests sees none of that, and every tab lists those areas under "Needs a person". What badday produces is evidence for the technical controls that show at the HTTP boundary. The mapping is a draft, written by developers. It is not a compliance assessment, and nobody has yet checked the citations against the source texts.

## Tried on code we did not write

Every config below was written by `badday record` from a scripted user session. Nobody described the backend by hand. `targets/` holds each session, the compose file that starts the target, and the results.

[OWASP Juice Shop](https://github.com/juice-shop/juice-shop) is a shop with planted defects. The session added, changed and deleted a delivery address as two customers.

| Check | Result |
|---|---|
| `cross-user-update` | broken. Bob sends a `PUT` for Alice's address and gets 200. The address now belongs to Bob, and Alice gets 400 when she asks for it |
| `broken-json` | broken. Cut-off JSON gets a 500 |
| `error-leak` | broken. The 500 carries a stack trace and file paths |
| `cross-user-read`, `cross-user-delete`, `cross-user-list` | kept |
| `no-credentials`, `garbage-token`, `protected-fields`, `body-too-large` | kept |

[VAmPI](https://github.com/erev0s/VAmPI) is an API with known defects. Its compose file runs one secure and one vulnerable instance of the same code. `targets/vampi` holds the config and both results.

| Check | Secure instance | Vulnerable instance |
|---|---|---|
| `cross-user-read` | kept. Bob gets 404 for Alice's book | broken. Bob gets 200 and reads Alice's secret |
| `no-credentials`, `garbage-token` | kept | kept |
| `body-too-large` | broken. A 10 MB body is accepted | broken |
| `keyless-duplicate`, `broken-json`, `error-leak` | kept | kept |

The other 24 checks report "not tested" there. VAmPI has no idempotency key, no webhook, no update or delete for books and no paging, and its other planted defects, such as SQL injection, are outside what badday tests. That is one catch, and the one the two instances differ in.

## Limits of version 0.1

- `badday record` learns resources that have a create route and at least one more route on the same path. It does not learn webhooks, and it stores the tokens it saw, which expire.

- The wizard takes a pasted token or cookie. It cannot log in with an email and a password yet. A `badday.config.mjs` can.
- The webhook pack sends an event that names one of your own records. A handler that looks up an object at Stripe, or acts only on an id that Stripe issued earlier, gives it nothing to count. Those webhooks report a warning, not a result.
- A backend that limits request rates answers 429 to badday's bursts. badday does not tell that apart from a refusal yet. Raise the limit for the test run.
- The path of a route takes one placeholder, `:id`. For a nested route such as `/events/7/tickets/:id`, create the parent in a `.mjs` config and write its id into the path.
- `init --from` reads OpenAPI in JSON, not YAML.
- Two replay checks need a slow variant of your create route in the config (`create.slow`), and report "not tested" without it.
- Webhook signing supports the Stripe format and a plain HMAC-SHA256 header.
- The privacy and transport packs, a Vitest adapter and a GitHub Action are planned for later versions.

## Development

```
pnpm install
pnpm test            # every check on both fixtures
pnpm status          # what exists and what is proven
pnpm build           # bundle the CLI to dist/cli.js
node dist/cli.js demo
```

Node 24 runs the TypeScript sources directly. The published bundle runs on Node 20 and later and has no runtime dependencies.

The repository holds two fixtures: `fixtures/shop-broken`, a small backend that has every defect, and `fixtures/shop-fixed`, the same backend with none. A check counts as proven only when it fails on the broken shop and passes on the fixed one. A check that has never refused anything proves nothing. `pnpm test --repeat 20` runs each check 20 times, for the ones that depend on timing.

## Licence

MIT.
