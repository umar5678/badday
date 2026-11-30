// A user sets the protected fields of the config, such as userId or total, in a create body and
// in an update body. A correct backend ignores or refuses them.
import { cap, createdId, createOne, createReq, ok, recordOf, statusOf, withFields, withId } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

/** A value of the same type as the honest one, which no backend would pick by itself. */
function hostile(honest: unknown, marker: string): unknown {
  if (typeof honest === 'number') return honest + 987_654
  if (typeof honest === 'boolean') return !honest
  return 'badday-' + marker
}

export const protectedFields: Check = {
  name: 'protected-fields',
  pack: 'access',
  creates: 2,
  promise: 'A user cannot set the protected fields of their own record.',
  consequence: 'A user can set fields that only your server may set, such as the owner or the price of an order.',
  question: 'if a user can set protected fields',

  needs(resource) {
    if (!resource.create) return `Your config gives the ${resource.name} resource no create route. Add one and this check runs.`
    if (!resource.protectedFields.length) return `Your config names no protected fields for ${resource.name}. Add protectedFields, such as ["userId", "total"], and this check runs.`
    return null
  },

  async run(ctx) {
    const { resource, owner, client } = ctx
    const fields = resource.protectedFields
    // An honest record shows what the server puts in each field.
    const honest = await createOne(ctx, owner, { note: 'an honest create, to learn the values the server sets' })
    const attack = Object.fromEntries(fields.map(f => [f, hostile(honest.doc[f], ctx.marker)]))
    const taken = (doc: unknown) => fields.filter(f => doc && typeof doc === 'object' && JSON.stringify((doc as Record<string, unknown>)[f]) === JSON.stringify(attack[f]))

    const req = createReq(ctx, owner)
    req.body = withFields(resource, req.body as Record<string, unknown>, attack)
    const created = await client.send(req)
    const madeId = createdId(ctx, created)
    if (madeId) ctx.track(owner, madeId)
    const onCreate = ok(created) ? taken(recordOf(ctx, created.response!.body)) : []
    created.note = onCreate.length ? `the create set ${onCreate.join(', ')}` : ok(created) ? 'the create ignored the protected fields' : `the create was refused with ${statusOf(created)}`

    let onUpdate: string[] = []
    if (resource.update) {
      const updated = await client.send({ actor: owner, method: resource.update.method, path: withId(resource.update.path, honest.id), body: withFields(resource, resource.update.body, attack) })
      let doc: unknown = ok(updated) ? recordOf(ctx, updated.response!.body) : null
      if (resource.get) {
        const read = await client.send({ actor: owner, method: 'GET', path: withId(resource.get, honest.id), note: `${cap(owner)} reads the record after the update` })
        // A record that vanished from its owner's view has a new owner.
        doc = ok(read) ? recordOf(ctx, read.response!.body) : doc
      }
      onUpdate = taken(doc)
      updated.note = onUpdate.length ? `the update set ${onUpdate.join(', ')}` : ok(updated) ? 'the update ignored the protected fields' : `the update was refused with ${statusOf(updated)}`
    }

    const set = [...new Set([...onCreate, ...onUpdate])]
    const story = `${cap(owner)} sent ${fields.join(', ')} in a create${resource.update ? ' and in an update' : ''}, with values of their own.`
    const facts = [{ label: `Protected fields the request could set, of ${fields.length}`, expected: '0', actual: set.length ? `${set.length} (${set.join(', ')})` : '0' }]
    if (set.length) {
      return {
        verdict: 'fail', facts,
        summary: `${story} Your app stored ${set.join(', ')} as sent.`,
        fixPrompt: `My backend copies fields from the request body into the record without a filter. A test sent ${fields.join(', ')} in the body of ${resource.create!.method} ${resource.create!.path}${resource.update ? ` and ${resource.update.method} ${resource.update.path}` : ''}, and the backend stored ${set.join(', ')} as sent. Only the server may set those fields.\n\nDo not spread or assign the request body into the record. Name the fields a client may set, copy only those, and compute the rest on the server. Validate the body against a schema that rejects or strips unknown fields.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} Your app kept its own values.` }
  },
}
