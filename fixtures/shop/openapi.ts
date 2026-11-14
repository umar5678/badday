// The OpenAPI description the shop serves at /openapi.json. The wizard and `init --from` read it.
const order = {
  type: 'object',
  properties: {
    id: { type: 'string' }, userId: { type: 'string' }, item: { type: 'string' }, qty: { type: 'integer' },
    total: { type: 'integer' }, status: { type: 'string', enum: ['pending', 'paid'] }, note: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' },
  },
}
const orderInput = {
  type: 'object',
  required: ['item', 'qty'],
  properties: { item: { type: 'string', example: 'pizza' }, qty: { type: 'integer', minimum: 1, maximum: 100 }, note: { type: 'string' } },
}
const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
const json = (schema: object) => ({ content: { 'application/json': { schema } } })

export const openapi = {
  openapi: '3.0.3',
  info: { title: 'badday demo shop', version: '1.0.0' },
  security: [{ bearer: [] }],
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }, schemas: { Order: order, OrderInput: orderInput } },
  paths: {
    '/orders': {
      get: {
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }, { name: 'cursor', in: 'query', schema: { type: 'string' } }],
        responses: { 200: json({ type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Order' } }, nextCursor: { type: 'string', nullable: true } } }) },
      },
      post: {
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }],
        requestBody: json({ $ref: '#/components/schemas/OrderInput' }),
        responses: { 201: json({ $ref: '#/components/schemas/Order' }) },
      },
    },
    '/orders/{id}': {
      parameters: [id],
      get: { responses: { 200: json({ $ref: '#/components/schemas/Order' }) } },
      patch: { requestBody: json({ type: 'object', properties: { qty: { type: 'integer', example: 2 } } }), responses: { 200: json({ $ref: '#/components/schemas/Order' }) } },
      delete: { responses: { 204: { description: 'deleted' } } },
    },
    '/payments': { get: { responses: { 200: json({ type: 'object' }) } } },
    '/webhooks/payment': { post: { security: [], responses: { 200: json({ type: 'object' }) } } },
  },
}
