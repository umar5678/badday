// Checks a learned config against the running backend, and fills in what a recording cannot show:
// if the list takes a page size, and how it reaches a second page. It creates 2 records per resource
// and deletes them if the config has a delete route.
import { randomBytes } from 'node:crypto'
import { Client } from '../engine/client.ts'
import { buildModel } from '../engine/config.ts'
import { createdId, createReq, idOf, idsByMarker, listPath, ok, pageOf, statusOf, withId } from '../engine/resource.ts'
import type { Config, Ctx, Exchange, ListSpec } from '../engine/types.ts'

const LIMITS = ['limit', 'per_page', 'page_size', 'pageSize', 'perPage', 'size', 'take']
const CURSORS = ['cursor', 'after', 'page_token', 'starting_after']
const PAGES = ['page']
const OFFSETS = ['offset', 'skip']
const unique = (list: (string | undefined)[]) => [...new Set(list.filter((x): x is string => !!x))]

export interface Probed { notes: string[]; open: string[] }

/** Probes every resource that has a create route. It changes the config in place. */
export async function probe(config: Config): Promise<Probed> {
  const notes: string[] = []
  const open: string[] = []
  for (const [index, spec] of config.resources.entries()) {
    if (!spec.create) continue
    let model = buildModel(config)
    const client = new Client(model)
    const made: string[] = []
    const ctxOf = (): Ctx => ({
      model, resource: model.resources[index], client, owner: model.owner, other: model.other,
      marker: 'bd-probe-' + randomBytes(3).toString('hex'), track: (_actor, id) => { made.push(id) }, unidentified: () => {},
    })
    let ctx = ctxOf()
    const { name } = spec
    const send = (path: string): Promise<Exchange> => client.send({ actor: model.owner, method: 'GET', path, quiet: true })

    const create = async (): Promise<{ exchange: Exchange; id: string | null }> => {
      const exchange = await client.send(createReq(ctx, model.owner, { quiet: true }))
      const id = ok(exchange) ? createdId(ctx, exchange, { lookup: true }) ?? (await idsByMarker(ctx, model.owner, [exchange]).catch(() => new Map<Exchange, string>())).get(exchange) ?? null : null
      if (id) made.push(id)
      return { exchange, id }
    }

    let first = await create()
    if (!ok(first.exchange) && spec.markerField) {
      // The marker may have gone into a field that does not take free text.
      const marker = spec.markerField
      delete spec.markerField
      model = buildModel(config)
      ctx = ctxOf()
      const plain = await create()
      if (ok(plain.exchange)) { first = plain; open.push(`${name}: the create route refused a marker in "${marker}", so badday stamps no marker. Name a free-text field in markerField if there is one.`) }
      else spec.markerField = marker
    }
    if (!ok(first.exchange)) {
      open.push(`${name}: the create route answered ${statusOf(first.exchange)} to the recorded body, sent again. The body may hold a value that works only once, such as a unique name. Correct create.body in the config.`)
      continue
    }
    if (!first.id) {
      open.push(`${name}: the create route works, and badday found no "${spec.idField ?? 'id'}" in its answer or in the list. Name the field that holds the id in idField.`)
      continue
    }
    await create()

    if (spec.list) {
      const list: ListSpec = typeof spec.list === 'string' ? { path: spec.list } : spec.list
      const whole = pageOf(await send(listPath(list)), list, name)
      if (!whole) open.push(`${name}: badday could not find the rows in the answer of the list. Name the field in list.items.`)
      else if (whole.rows.length < 2) notes.push(`${name}: the list showed fewer than 2 records after badday created 2, so badday could not test its paging.`)
      else {
        // The page size: the parameter that makes the list shorter. Some backends add a fixed row to every
        // page, so the test is fewer rows than the whole list, not exactly one.
        let limit: string | undefined
        for (const param of unique([list.limitParam, ...LIMITS])) {
          const page = pageOf(await send(listPath(list, { [param]: '1' })), list, name)
          if (page && page.rows.length >= 1 && page.rows.length < whole.rows.length) { limit = param; break }
        }
        delete list.cursorParam; delete list.pageParam; delete list.offsetParam
        if (!limit) {
          delete list.limitParam
          notes.push(`${name}: the list takes no page size. It returns every record in one answer.`)
        } else {
          list.limitParam = limit
          const one = pageOf(await send(listPath(list, { [limit]: '1' })), list, name)!
          const firstId = idOf(ctx, one.rows[0])
          const moves = async (params: Record<string, string>) => {
            const page = pageOf(await send(listPath(list, { [limit!]: '1', ...params })), list, name)
            return !!page && page.rows.length >= 1 && idOf(ctx, page.rows[0]) !== firstId
          }
          let how = ''
          if (one.next) {
            for (const param of CURSORS) if (await moves({ [param]: one.next })) { if (param !== 'cursor') list.cursorParam = param; how = `a cursor in "${param}"`; break }
          }
          if (!how) for (const param of PAGES) if (await moves({ [param]: '2' })) { list.pageParam = param; how = `a page number in "${param}"`; break }
          if (!how) for (const param of OFFSETS) if (await moves({ [param]: '1' })) { list.offsetParam = param; how = `an offset in "${param}"`; break }
          notes.push(how ? `${name}: the list takes a page size in "${limit}" and pages by ${how}.` : `${name}: the list takes a page size in "${limit}", and badday found no way to ask for a second page.`)
        }
      }
      spec.list = Object.keys(list).length > 1 ? list : list.path
    }

    if (spec.get) {
      const read = await send(withId(spec.get, first.id))
      if (!ok(read) || idOf(ctx, read.response!.body) !== first.id) {
        open.push(`${name}: GET ${spec.get} answered ${statusOf(read)} for a record badday had just created with the id ${first.id}. Check get and idField.`)
      }
    }

    const remove = model.resources[index].remove
    if (remove) for (const id of new Set(made)) await client.send({ actor: model.owner, method: remove.method, path: withId(remove.path, id), quiet: true })
    else notes.push(`${name}: badday left ${new Set(made).size} test records behind, because it knows no delete route.`)
  }
  return { notes, open }
}
