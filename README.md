# badday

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

badday is a command-line tool. You point it at a running HTTP backend. It sends the traffic that breaks backends in production, then reports which promises the backend broke, with the requests and responses as evidence. It never reads your code, so it works against Express, Django, Rails, Go or anything else that speaks HTTP.

## What it checks

| Pack | Checks | It sends |
|---|---|---|
| Replay | 8 | The same request again: 20 copies at once, a late retry, a retry during a running request, a retry after a dropped connection, one user's key sent by another |
| Webhooks | 7 | One event delivered 3 times, 5 copies at once, a wrong signature, no signature, an old timestamp, a body changed after signing, an unknown event type |
| Pagination and input | 9 | Garbage and damaged cursors, another user's cursor, `limit=100000`, bad limits, a list walk while records arrive, a 10 MB body, broken JSON |
| Access | 7 | Every route with no credentials and with a made-up token, one user reading, changing, deleting and listing another user's records, fields only the server may set |

`npx badday list` prints every check with the promise it tests.

Each result is one of four verdicts: kept, broken, warning or not tested. A check that could not run is never counted as kept.

## Test your own app

Start your app on your machine, then pick the path that fits you.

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

This prints a brief with the loop, the place to look for routes and auth, every config field and the shape of the output. The loop is short: write `badday.config.json`, run `npx badday validate` until it reports no problem, then run `npx badday run --json`. `validate` names the path, the problem and the fix for each error.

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

```
npx badday run                              # every check
npx badday run --only replay,cross-user-read
npx badday run --skip webhooks
npx badday run --detail                     # print the requests of each failure
npx badday run --json                       # one JSON document, for CI and agents
npx badday init --from openapi.json         # draft a config from an OpenAPI file or URL
```

`run` also writes `badday-report.html`, one self-contained file with every request and response. `--no-html` turns that off.

Exit code 0 means no check failed, 1 means a check failed, and 2 means the config or the target was not usable.

## Safety

badday creates records and sends hostile input. It is built to be run against your own machine.

- It refuses any host that is not `localhost` or a private address. `--i-own-this-server <hostname>` lifts that, and you have to name the host.
- Before it starts, it prints the most records it can create.
- If a resource has a `remove` route, badday deletes what it created. If not, the report says how many records it left behind.
- It never runs a destructive request against a record it did not create.

Running badday against a server you do not own can be illegal. Do not do it.

## Standards

The HTML report has a tab for HIPAA, GDPR, PCI DSS, SOC 2 and the OWASP API Top 10. Each tab regroups the same results by the control they give evidence for.

Read those tabs for what they are. Most of each standard is about the organisation: contracts, training, backups, encryption of stored data. A tool that sends HTTP requests sees none of that, and every tab lists those areas under "Needs a person". What badday produces is evidence for the technical controls that show at the HTTP boundary. The mapping is a draft, written by developers. It is not a compliance assessment, and nobody has yet checked the citations against the source texts.

## Limits of version 0.1

- The wizard takes a pasted token or cookie. It cannot log in with an email and a password yet.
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
