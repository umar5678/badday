// Drafts a config from an OpenAPI description. It works out which route creates, which reads
// by id and which field is the id. What it cannot work out it puts in `questions`. It never
// fills a gap with a guess.
import type { Config, ListSpec, ResourceConfig } from './types.ts'

type Json = Record<string, any>

const LIMIT_PARAMS = ['limit', 'per_page', 'page_size', 'pageSize', 'perPage', 'size', 'take', 'first']
const CURSOR_PARAMS = ['cursor', 'after', 'starting_after', 'page_token', 'pageToken', 'next', 'next_token']
const MARKER_FIELDS = ['note', 'notes', 'description', 'comment', 'memo', 'reference']
const PROTECTED = /^(user_?id|owner(_?id)?|account_?id|tenant_?id|total|amount|price|status|role|is_?admin|paid|balance)$/i
const SKIP = /\/(login|logout|auth|signup|register|token|webhooks?|health)(\/|$)/i

export interface Draft { config: Config; questions: string[]; found: string[] }

export function draftFromOpenApi(doc: Json, baseUrl: string): Draft {
  const questions: string[] = []
  const found: string[] = []
  const resolve = (node: Json | undefined, depth = 0): Json | undefined => {
    if (!node || depth > 8) return node
    if (typeof node.$ref === 'string') return resolve(node.$ref.replace(/^#\//, '').split('/').reduce((at: Json | undefined, key: string) => at?.[key], doc), depth + 1)
    if (Array.isArray(node.allOf)) return node.allOf.map((s: Json) => resolve(s, depth + 1)).reduce((all: Json, s: Json | undefined) => ({ ...all, ...s, properties: { ...all.properties, ...s?.properties }, required: [...(all.required ?? []), ...(s?.required ?? [])] }), {})
    return node
  }
  const sample = (schemaNode: Json | undefined, depth = 0): unknown => {
    const schema = resolve(schemaNode)
    if (!schema || depth > 4) return undefined
    if (schema.example !== undefined) return schema.example
    if (schema.default !== undefined) return schema.default
    if (schema.enum) return schema.enum[0]
    if (schema.type === 'object' || schema.properties) {
      const required: string[] = schema.required ?? []
      const keys = Object.keys(schema.properties ?? {}).filter(k => !resolve(schema.properties[k])?.readOnly && (!required.length || required.includes(k)))
      return Object.fromEntries(keys.map(k => [k, sample(schema.properties[k], depth + 1)]).filter(([, v]) => v !== undefined))
    }
    if (schema.type === 'array') return [sample(schema.items, depth + 1)].filter(v => v !== undefined)
    if (schema.type === 'integer' || schema.type === 'number') return schema.minimum ?? 1
    if (schema.type === 'boolean') return true
    if (schema.format === 'email') return 'badday@example.com'
    if (schema.format === 'date-time') return '2026-01-01T00:00:00Z'
    if (schema.format === 'date') return '2026-01-01'
    if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000000'
    return 'test'
  }
  const jsonSchema = (holder: Json | undefined): Json | undefined => {
    const content = resolve(holder)?.content ?? {}
    const media = content['application/json'] ?? Object.entries(content).find(([type]) => type.includes('json'))?.[1]
    return (media as Json | undefined)?.example !== undefined ? { example: (media as Json).example } : resolve((media as Json | undefined)?.schema)
  }
  const success = (operation: Json): Json | undefined => {
    const code = Object.keys(operation.responses ?? {}).find(c => /^2/.test(c))
    return code ? jsonSchema(operation.responses[code]) : undefined
  }
  const params = (operation: Json, pathItem: Json): Json[] => [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])].map((p: Json) => resolve(p)!).filter(Boolean)

  const prefix = (() => { try { return new URL(doc.servers?.[0]?.url ?? '', baseUrl).pathname.replace(/\/$/, '') } catch { return '' } })()
  const paths: Json = doc.paths ?? {}
  const resources: ResourceConfig[] = []

  for (const [path, item] of Object.entries(paths) as [string, Json][]) {
    if (path.includes('{') || SKIP.test(path) || !item.post) continue
    const name = path.split('/').filter(Boolean).pop()!
    const full = prefix + path
    const resource: ResourceConfig = { name }

    const requestSchema = jsonSchema(item.post.requestBody)
    const body = sample(requestSchema)
    if (body && typeof body === 'object' && !Array.isArray(body)) resource.create = { method: 'POST', path: full, body: body as Record<string, unknown> }
    else {
      resource.create = { method: 'POST', path: full, body: {} }
      questions.push(`POST ${path} has no JSON body in the description. Write a body the backend accepts in resources "${name}", create.body.`)
    }
    const key = params(item.post, item).find(p => p.in === 'header' && /idempoten/i.test(p.name))
    if (key) resource.idempotencyHeader = key.name
    const marker = MARKER_FIELDS.find(f => resolve(requestSchema?.properties?.[f])?.type === 'string')
    if (marker) resource.markerField = marker

    if (item.get) {
      const query = params(item.get, item).filter(p => p.in === 'query').map(p => p.name as string)
      const list: ListSpec = { path: full }
      const limit = LIMIT_PARAMS.find(p => query.includes(p))
      const cursor = CURSOR_PARAMS.find(p => query.includes(p))
      if (limit) list.limitParam = limit
      if (cursor && cursor !== 'cursor') list.cursorParam = cursor
      resource.list = limit || list.cursorParam ? list : full
    }

    const single = Object.entries(paths).find(([p]) => new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\{[^/}]+\\}$`).test(p)) as [string, Json] | undefined
    if (single) {
      const withId = prefix + single[0].replace(/\{[^}]+\}$/, ':id')
      if (single[1].get) resource.get = withId
      const update = single[1].patch ? 'PATCH' : single[1].put ? 'PUT' : null
      if (update) {
        const updateBody = sample(jsonSchema(single[1][update.toLowerCase()].requestBody))
        resource.update = { method: update, path: withId, body: updateBody && typeof updateBody === 'object' && !Array.isArray(updateBody) ? updateBody as Record<string, unknown> : {} }
        if (!Object.keys(resource.update.body!).length) questions.push(`${update} ${single[0]} has no JSON body in the description. Write one field to change in resources "${name}", update.body.`)
      }
      if (single[1].delete) resource.remove = { method: 'DELETE', path: withId }
    }

    const record = success(item.post)
    const fieldsOf = Object.keys(record?.properties ?? (record?.example && typeof record.example === 'object' ? record.example : {}))
    if (fieldsOf.length && !fieldsOf.includes('id')) {
      const ids = fieldsOf.filter(f => /(^|_)id$|Id$|^uuid$/.test(f))
      if (ids.length === 1) resource.idField = ids[0]
      else questions.push(`badday cannot tell which field of ${name} is the id. The response of POST ${path} has: ${fieldsOf.join(', ')}. Set idField in resources "${name}".`)
    }
    const sent = Object.keys(requestSchema?.properties ?? {})
    const guarded = fieldsOf.filter(f => PROTECTED.test(f) && (!sent.includes(f) || resolve(record?.properties?.[f])?.readOnly))
    if (guarded.length) resource.protectedFields = guarded

    found.push(`${name}: ${['create', 'get', 'list', 'update', 'remove'].filter(k => (resource as Json)[k]).join(', ')}`)
    resources.push(resource)
  }

  if (!resources.length) questions.push('The description has no path with a POST that creates a record, so badday found no resource. Write the resources by hand.')
  const scheme = Object.values((doc.components?.securitySchemes ?? {}) as Json).map(s => resolve(s as Json)!)[0]
  const header = scheme?.type === 'apiKey' && scheme.in === 'header' ? scheme.name : scheme?.type === 'apiKey' && scheme.in === 'cookie' ? 'Cookie' : 'Authorization'
  const value = header === 'Authorization' ? 'Bearer <token of test user N>' : header === 'Cookie' ? `${scheme.name}=<session of test user N>` : '<key of test user N>'
  questions.push('Fill in the credentials of two different test users under actors.')
  if (Object.keys(paths).some(p => /webhook/i.test(p))) questions.push('The description has a webhook path. badday cannot learn the signing scheme or the secret from it. Add a webhooks entry by hand.')

  return {
    found,
    questions,
    config: {
      baseUrl,
      actors: { alice: { headers: { [header]: value.replace('N', '1') } }, bob: { headers: { [header]: value.replace('N', '2') } } },
      resources,
    },
  }
}
