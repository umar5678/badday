import { isIP } from 'node:net'
import type { Config, ListSpec, Model, Resource, Route, RouteSpec } from './types.ts'

/** A problem the user must fix before a run can start. The CLI exits with code 2. */
export class UsageError extends Error {}

export const defineConfig = (config: Config): Config => config

const route = (spec: RouteSpec | string | undefined, method: string): Route | undefined => {
  if (!spec) return undefined
  if (typeof spec === 'string') return { method, path: spec }
  return { method: (spec.method ?? method).toUpperCase(), path: spec.path, body: spec.body, slow: spec.slow }
}

export function buildModel(config: Config): Model {
  let base: URL
  try { base = new URL(config.baseUrl) } catch {
    throw new UsageError(`baseUrl is "${config.baseUrl}", which is not a URL. Write it like http://localhost:3000.`)
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new UsageError(`baseUrl must start with http:// or https://. It starts with ${base.protocol}`)
  }
  const names = Object.keys(config.actors ?? {})
  if (!names.length) throw new UsageError('The config has no actors. Add one actor with the headers of a test user.')

  const resources: Resource[] = (config.resources ?? []).map(r => {
    const list: ListSpec | undefined = typeof r.list === 'string' ? { path: r.list } : r.list
    return {
      name: r.name,
      singular: r.name.endsWith('s') ? r.name.slice(0, -1) : r.name,
      idField: r.idField ?? 'id',
      envelope: r.envelope,
      create: route(r.create, 'POST'),
      get: r.get,
      list,
      update: route(r.update, 'PATCH'),
      remove: route(r.remove, 'DELETE'),
      idempotencyHeader: r.idempotencyHeader,
      idempotencyField: r.idempotencyField,
      duplicates: r.duplicates,
      protectedFields: r.protectedFields ?? [],
      markerField: r.markerField,
      public: r.public ?? [],
      shared: [...new Set([...(r.shared ?? []), ...(r.public ?? [])])],
    }
  })
  return { base, actors: config.actors, owner: names[0], other: names[1] ?? null, resources, webhooks: config.webhooks ?? [] }
}

/** True for localhost and for private address ranges, where a test run cannot hit a stranger. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (isIP(host) === 6) return host === '::1' || /^f[cd]/.test(host) || host.startsWith('fe80:')
  if (isIP(host) !== 4) return false
  const [a, b] = host.split('.').map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}
