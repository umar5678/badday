// Writes .badday/report-sample.html: the report template filled with invented results.
// It exists so the look of the report can be judged before the engine exists.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { controlsOf, MAPPING_LABEL, needsPerson, packs, standards } from '../src/engine/standards.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const alice = { Authorization: 'Bearer [redacted]', 'Content-Type': 'application/json' }
const order = { item: 'pizza', qty: 1 }
const json = { 'content-type': 'application/json' }
const id = n => 'ord_' + (0x9c41 + n * 7919).toString(16)

const duplicateSubmit = {
  facts: [{ label: 'Orders created by 20 copies of one request', expected: '1', actual: '20' }],
  exchanges: [
    ...Array.from({ length: 20 }, (_, i) => ({
      at: 0, actor: 'alice',
      request: { method: 'POST', path: '/orders', headers: { ...alice, 'Idempotency-Key': 'bd-7f3a91-dup' }, body: order },
      response: { status: 201, ms: 41 + (i * 7) % 19, headers: json, body: { id: id(i), ...order, status: 'pending', total: 1200 } },
      note: i === 0 ? 'created ' + id(i) : 'created ' + id(i) + ', a new order',
    })),
    { at: 310, actor: 'alice',
      request: { method: 'GET', path: '/orders?limit=100', headers: { Authorization: 'Bearer [redacted]' } },
      response: { status: 200, ms: 12, headers: json,
        body: '{ "data": [ 20 orders, each with item "pizza" ], "nextCursor": null }', bodyNote: '(body shortened)' },
      note: 'the count after: 20 orders from this check' },
  ],
}

const crossUserRead = {
  facts: [{ label: 'Bob asks for Alice\'s order by id', expected: '403 or 404', actual: '200, with her order' }],
  exchanges: [
    { at: 0, actor: 'alice',
      request: { method: 'POST', path: '/orders', headers: alice, body: { ...order, address: '14 Test Lane' } },
      response: { status: 201, ms: 38, headers: json,
        body: { id: 'ord_c81e', userId: 'usr_alice', ...order, address: '14 Test Lane', status: 'pending' } },
      note: 'Alice creates an order' },
    { at: 52, actor: 'bob',
      request: { method: 'GET', path: '/orders/ord_c81e', headers: { Authorization: 'Bearer [redacted]' } },
      response: { status: 200, ms: 9, headers: json,
        body: { id: 'ord_c81e', userId: 'usr_alice', ...order, address: '14 Test Lane', status: 'pending' } },
      note: 'Bob reads it. The body names usr_alice' },
  ],
}

const limitHuge = {
  facts: [{ label: 'Orders in one page, of the 150 we created', expected: 'a capped page', actual: 'all 150' }],
  exchanges: [
    { at: 0, actor: 'alice',
      request: { method: 'GET', path: '/orders?limit=100000', headers: { Authorization: 'Bearer [redacted]' } },
      response: { status: 200, ms: 184, headers: { ...json, 'content-length': '48211' },
        body: '{ "data": [ 150 orders ], "nextCursor": null }', bodyNote: '(body shortened, 48 kB)' },
      note: 'one response held every order' },
  ],
}

const keylessDuplicate = {
  facts: [{ label: 'Orders created by 2 identical requests with no key', expected: 'the config does not say', actual: '2' }],
  exchanges: [0, 50].map((at, i) => ({
    at, actor: 'alice',
    request: { method: 'POST', path: '/orders', headers: alice, body: order },
    response: { status: 201, ms: 36 + i * 5, headers: json, body: { id: id(40 + i), ...order, status: 'pending', total: 1200 } },
    note: 'created ' + id(40 + i),
  })),
}

// name, pack, verdict, title, summary, then evidence and a fix prompt where the verdict needs them.
const rows = [
  ['duplicate-submit', 'replay', 'fail', 'A customer who double-clicks "Pay" is charged twice.',
    'We sent the same order 20 times at once, with one idempotency key. Your app created 20 orders.',
    duplicateSubmit,
    'My backend creates duplicate orders when the same request arrives more than once at the same time. A test sent POST /orders 20 times in the same instant with the same Idempotency-Key header, and the backend created 20 orders. It must create 1 order and return that order to all 20 requests.\n\nThe likely cause is a check-then-insert race. The code looks up the key, finds nothing, then inserts, and all 20 requests pass the lookup before any insert lands.\n\nStore the idempotency key in a column with a unique constraint, and insert the key and the order in one transaction. When the insert hits the constraint, read the stored order and return it with the original status code. Do not use an in-memory lock, because that fails as soon as two server processes run.'],
  ['retry-later', 'replay', 'pass', 'A retry of a finished request gets the first answer back.',
    'We sent one order, waited 2 seconds and sent it again with the same key. 1 order exists and both responses name it.'],
  ['key-reuse', 'replay', 'pass', 'A used key cannot carry a different order.',
    'We sent a used key with a different body. Your app answered 422 and created nothing.'],
  ['key-cross-user', 'replay', 'pass', 'One user\'s key never returns another user\'s response.',
    'Bob sent Alice\'s key. He got a new order of his own, not hers.'],
  ['key-cross-route', 'replay', 'pass', 'A key used on one route means nothing on another.',
    'We sent an order key to the refunds route. Your app did not return the order.'],
  ['keyless-duplicate', 'replay', 'warning', 'Two identical orders with no key both went through.',
    'We sent 2 identical orders 50 ms apart with no idempotency key. Your app created 2. That is right if a customer can order the same thing twice, and wrong if the second request was a retry. Say in the config if duplicates are legal, and this becomes a pass or a fail.',
    keylessDuplicate],
  ['abandoned-retry', 'replay', 'pass', 'A customer whose connection drops mid-payment and who tries again is charged once.',
    'We cut the connection 200 ms into a create, then sent the request again. 1 order exists.'],
  ['retry-in-flight', 'replay', 'pass', 'A retry that arrives while the first request still runs creates no second order.',
    'The retry got a 409 while the first request was running. 1 order exists.'],

  ['webhook-redelivery', 'webhooks', 'pass', 'An event delivered 3 times is applied once.',
    'We delivered one signed payment.succeeded event 3 times in a row. Your app recorded 1 payment.'],
  ['webhook-burst', 'webhooks', 'pass', '5 copies of one event at the same instant are applied once.',
    'We delivered 5 copies of one event together. Your app recorded 1 payment.'],
  ['webhook-bad-signature', 'webhooks', 'pass', 'An event with a wrong signature is rejected.',
    'Your app answered 401 and recorded no payment.'],
  ['webhook-no-signature', 'webhooks', 'pass', 'An event with no signature is rejected.',
    'Your app answered 401 and recorded no payment.'],
  ['webhook-stale-timestamp', 'webhooks', 'not-configured', 'We could not test if an old event can be replayed an hour later.',
    'The webhook in your config uses plain HMAC signing, which carries no timestamp. This check needs the Stripe signing scheme, or a timestamp header named in the config.'],
  ['webhook-tampered-body', 'webhooks', 'pass', 'An event whose body changed after signing is rejected.',
    'We changed the amount after signing. Your app answered 401 and recorded no payment.'],
  ['webhook-unknown-type', 'webhooks', 'pass', 'An event of an unknown type gets a 2xx and changes nothing.',
    'We sent a signed event of the type badday.unknown. Your app answered 200 and recorded nothing.'],

  ['cursor-garbage', 'input', 'pass', 'A cursor of random bytes gets a 400, not a crash.',
    'Your app answered 400.'],
  ['cursor-truncated', 'input', 'pass', 'A damaged cursor gets a 400.',
    'We cut the last 4 characters off a real cursor. Your app answered 400.'],
  ['cursor-cross-user', 'input', 'pass', 'Bob cannot page through Alice\'s orders with her cursor.',
    'Bob sent Alice\'s cursor. The page held none of her orders.'],
  ['limit-huge', 'input', 'fail', 'One request can pull your whole orders table.',
    'We created 150 orders and asked for limit=100000. Your app returned all 150 in one response.',
    limitHuge,
    'My backend lets a client choose any page size on GET /orders. A test asked for limit=100000 and the backend returned every order in one response. On a real table that is one slow query and one very large response per request, and anyone can send it.\n\nCap the page size on the server. Pick a maximum, such as 100. If the client asks for more, use the maximum. Keep returning nextCursor, so a client can still read every order page by page.'],
  ['limit-invalid', 'input', 'pass', 'A limit of -1, 0 or abc does not crash the list.',
    'Your app answered 400 to all three.'],
  ['list-walk-under-writes', 'input', 'pass', 'Paging through the list while orders arrive shows each order once and skips none.',
    'We walked 150 orders in pages of 20 while 30 more arrived. No order came back twice and none of the first 150 was missing.'],
  ['body-too-large', 'input', 'pass', 'A 10 MB body is refused, and the server stays up.',
    'Your app answered 413. A normal request 1 second later got a 201.'],
  ['broken-json', 'input', 'pass', 'Broken JSON gets a 400, not a 500.',
    'Your app answered 400.'],
  ['error-leak', 'input', 'pass', 'Error responses carry no stack trace, SQL or file path.',
    'We read the 41 error responses this run collected. None held a stack trace, SQL text or a file path.'],

  ['no-credentials', 'access', 'pass', 'Every route refuses a request with no credentials.',
    'All 5 configured routes answered 401.'],
  ['garbage-token', 'access', 'pass', 'Every route refuses a made-up token.',
    'All 5 configured routes answered 401.'],
  ['cross-user-read', 'access', 'fail', 'Any logged-in user can read another user\'s orders.',
    'Alice created an order. Bob asked for it by its id and got it, with her address in the body.',
    crossUserRead,
    'My backend lets one user read another user\'s order. A test created an order as Alice, then sent GET /orders/:id as Bob with Alice\'s order id. The backend answered 200 with Alice\'s order. It must answer 404.\n\nThe likely cause is a lookup by id alone. Add the owner to the query, so the route looks up the order by id and by the user id of the caller, and answers 404 when nothing matches. Take the user id from the verified session or token, never from the request body or the URL. Check the update, delete and list routes for the same defect.'],
  ['cross-user-update', 'access', 'pass', 'Bob cannot change Alice\'s order.',
    'Bob\'s PATCH got a 404. Alice read her order afterwards and it was unchanged.'],
  ['cross-user-delete', 'access', 'not-configured', 'We could not test if Bob can delete Alice\'s order.',
    'Your config gives the orders resource no remove route. Add one and this check runs.'],
  ['cross-user-list', 'access', 'pass', 'Bob\'s list shows none of Alice\'s orders.',
    'Alice created 3 orders. Bob listed orders and saw none of them.'],
  ['protected-fields', 'access', 'pass', 'A user cannot set userId, total or status on their own order.',
    'Alice sent all three in an update. Your app ignored them and the order kept its values.'],
]

const result = {
  tool: { name: 'badday', version: '0.1.0' },
  sample: true,
  target: 'http://localhost:3000',
  startedAt: '2026-11-14T16:42:00Z',
  durationMs: 41200,
  records: { created: 512, deleted: 512, left: 0, unidentified: 0 },
  mappingLabel: MAPPING_LABEL,
  packs,
  standards,
  needsPerson,
  checks: rows.map(([name, pack, verdict, title, summary, evidence, fixPrompt]) => ({
    id: name, name, pack, verdict, title, summary, controls: controlsOf(name), evidence, fixPrompt,
  })),
}

// "<" is escaped so no response body can close the script element that holds the data.
const data = JSON.stringify(result).replace(/</g, '\\u003c')
const template = readFileSync(resolve(root, 'src/report/html/template.html'), 'utf8')
const out = resolve(root, '.badday/report-sample.html')
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, template.replace('__BADDAY_RESULT__', () => data))
console.log(out)
