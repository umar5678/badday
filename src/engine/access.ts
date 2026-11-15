// What the access checks share.
import { randomBytes } from 'node:crypto'
import { crashed, createdId, createOne, createReq, ok, recordOf, statusOf, withId } from './resource.ts'
import type { Check, Ctx, Model, Req, Resource } from './types.ts'

export function needsTwoUsers(resource: Resource, model: Model, route: 'get' | 'update' | 'remove' | 'list'): string | null {
  if (!model.other) return 'This check needs two users. Add a second actor to the config.'
  if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
  if (!resource[route]) return `Your config gives the ${resource.name} resource no ${route} route. Add one and this check runs.`
  if (route === 'get' || route === 'list') return sharedByDesign(resource, route)
  return null
}

/** The reason a check on one user reading another user's records has nothing to test, or null. */
export function sharedByDesign(resource: Resource, route: 'get' | 'list'): string | null {
  if (!resource.shared.includes(route)) return null
  const who = resource.public.includes(route) ? 'anyone' : 'every logged-in user'
  return `Your config says ${who} may ${route === 'list' ? `list all ${resource.name}` : `read any ${resource.singular} by its id`}, so one user seeing the ${resource.name} of another is not a defect here.`
}

/** Reads a record as its owner. Returns null if the backend says it is gone. */
export async function readAs(ctx: Ctx, actor: string, id: string, note: string): Promise<Record<string, unknown> | null> {
  const sent = await ctx.client.send({ actor, method: 'GET', path: withId(ctx.resource.get!, id), note })
  return ok(sent) ? recordOf(ctx, sent.response!.body) ?? sent.response!.body as Record<string, unknown> : null
}

interface Lockout {
  name: string
  promise: string
  consequence: string
  question: string
  /** Completes "a request with ...". */
  what: string
  /** The headers to send in place of real credentials. */
  headers(model: Model): Record<string, string>
  remedy: string
}

/** A check that calls every configured route of a resource without valid credentials. Each one must refuse. */
export function lockedRoutesCheck(spec: Lockout): Check {
  return {
    name: spec.name,
    pack: 'access',
    creates: 2,
    promise: spec.promise,
    consequence: spec.consequence,
    question: spec.question,
    needs: resource => {
      const guarded = (['list', 'get'] as const).filter(r => resource[r] && !resource.public.includes(r))
      if (guarded.length || resource.create || resource.update || resource.remove) return null
      return `Your config says every route of ${resource.name} is public, so no route is left that must refuse.`
    },

    async run(ctx) {
      const { resource, owner, client } = ctx
      const headers = spec.headers(ctx.model)
      const record = resource.create ? await createOne(ctx, owner, { quiet: true }) : null

      const probes: Req[] = []
      // A route the config calls public is meant to answer, so it is not probed.
      if (resource.list && !resource.public.includes('list')) probes.push({ method: 'GET', path: resource.list.path })
      if (resource.get && record && !resource.public.includes('get')) probes.push({ method: 'GET', path: withId(resource.get, record.id) })
      if (resource.create) probes.push({ ...createReq(ctx, null), actor: null })
      if (resource.update && record) probes.push({ method: resource.update.method, path: withId(resource.update.path, record.id), body: resource.update.body ?? {} })
      // The delete goes last, and only against the record this check created.
      if (resource.remove && record) probes.push({ method: resource.remove.method, path: withId(resource.remove.path, record.id) })

      const open: string[] = []
      const broke: string[] = []
      for (const probe of probes) {
        const sent = await client.send({ ...probe, actor: null, headers })
        const label = `${probe.method} ${probe.path.replace(record?.id ?? '\0', ':id')}`
        sent.note = ok(sent) ? `answered ${statusOf(sent)} with ${spec.what}` : `refused with ${statusOf(sent)}`
        if (ok(sent)) open.push(label)
        else if (crashed(sent)) broke.push(label)
        // A create that got through made a record nobody owns. Try to delete it as the owner.
        const strayId = probe.method === resource.create?.method && probe.path === resource.create?.path ? createdId(ctx, sent) : null
        if (strayId) ctx.track(owner, strayId)
      }

      const facts = [{ label: `Routes that answer a request with ${spec.what}, of ${probes.length}`, expected: '0', actual: String(open.length) }]
      const story = `We called the ${probes.length} configured routes of ${resource.name} with ${spec.what}.`
      if (open.length) {
        return {
          verdict: 'fail', facts,
          summary: `${story} ${open.length} answered with success: ${open.join(', ')}.`,
          fixPrompt: `My backend answers requests that carry ${spec.what}. A test called every route of ${resource.name}, and these answered with success: ${open.join(', ')}. Each one must answer 401.\n\n${spec.remedy}`,
        }
      }
      if (broke.length) return { verdict: 'warning', facts, title: `A request with ${spec.what} gets a server error.`, summary: `${story} None answered with success, and ${broke.join(', ')} answered with a server error. 401 is the right answer.` }
      return { verdict: 'pass', facts, summary: `${story} Every one refused.` }
    },
  }
}

/** Credentials with the shape of the real ones and a value no backend has issued. */
export function garbageHeaders(model: Model): Record<string, string> {
  const fake = 'badday-' + randomBytes(12).toString('hex')
  return Object.fromEntries(Object.entries(model.actors[model.owner].headers).map(([name, value]) => {
    const scheme = value.match(/^(\w+) /)
    return [name, scheme ? scheme[1] + ' ' + fake : fake]
  }))
}
