// The badday config for the shop. Both fixtures and the demo use it.
import type { Config } from '../../src/engine/types.ts'
import { WEBHOOK_SECRET, type Dialect } from './server.ts'

const actors = {
  alice: { headers: { Authorization: 'Bearer alice-token' } },
  bob: { headers: { Authorization: 'Bearer bob-token' } },
}
const webhooks = [{
  path: '/webhooks/payment',
  signing: { scheme: 'stripe' as const, secret: WEBHOOK_SECRET },
  event: { type: 'payment.succeeded', data: { orderId: '$orders.id' } },
  effect: { list: '/payments' },
}]

export function shopConfig(baseUrl: string, dialect: Dialect = 'flat'): Config {
  if (dialect === 'wrapped') {
    // The same shop in the shape many real backends have: wrapped bodies, pages by number, the key in the body.
    return {
      baseUrl, actors,
      webhooks: [{ ...webhooks[0], effect: { list: { path: '/payments', limitParam: 'per_page', pageParam: 'page' } } }],
      resources: [{
        name: 'orders',
        envelope: 'order',
        create: { method: 'POST', path: '/orders', body: { order: { item: 'pizza', qty: 1 } }, slow: { body: { item: 'slow-pizza' }, ms: 300 } },
        get: '/orders/:id',
        list: { path: '/orders', limitParam: 'per_page', pageParam: 'page', maxLimit: 100 },
        update: { method: 'PATCH', path: '/orders/:id', body: { order: { qty: 2 } } },
        remove: { method: 'DELETE', path: '/orders/:id' },
        idempotencyField: 'request_id',
        duplicates: 'forbidden',
        protectedFields: ['userId', 'total', 'status'],
        markerField: 'note',
      }],
    }
  }
  return {
    baseUrl, actors, webhooks,
    resources: [{
      name: 'orders',
      create: { method: 'POST', path: '/orders', body: { item: 'pizza', qty: 1 }, slow: { body: { item: 'slow-pizza' }, ms: 300 } },
      get: '/orders/:id',
      list: { path: '/orders', limitParam: 'limit', maxLimit: 100 },
      update: { method: 'PATCH', path: '/orders/:id', body: { qty: 2 } },
      remove: { method: 'DELETE', path: '/orders/:id' },
      idempotencyHeader: 'Idempotency-Key',
      duplicates: 'forbidden',
      protectedFields: ['userId', 'total', 'status'],
      markerField: 'note',
    }],
  }
}
