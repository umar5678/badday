// The badday config for the shop. Both fixtures and the demo use it.
import type { Config } from '../../src/engine/types.ts'
import { WEBHOOK_SECRET } from './server.ts'

export function shopConfig(baseUrl: string): Config {
  return {
    baseUrl,
    actors: {
      alice: { headers: { Authorization: 'Bearer alice-token' } },
      bob: { headers: { Authorization: 'Bearer bob-token' } },
    },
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
    webhooks: [{
      path: '/webhooks/payment',
      signing: { scheme: 'stripe', secret: WEBHOOK_SECRET },
      event: { type: 'payment.succeeded', data: { orderId: '$orders.id' } },
      effect: { list: '/payments' },
    }],
  }
}
