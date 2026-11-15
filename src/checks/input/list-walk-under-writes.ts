// Reads the whole list page by page while new records arrive.
// A correct backend returns no record twice and skips none that existed at the start.
import { cap, createMany, idOf, listPath, needsCreateAndList, pageOf, pager, pagesByNumber, statusOf } from '../../engine/resource.ts'
import type { Check } from '../../engine/types.ts'

const START = 30
const PAGE = 10
const PER_PAGE_WRITES = 2
const MAX_WRITES = 10
const MAX_PAGES = 60

export const listWalkUnderWrites: Check = {
  name: 'list-walk-under-writes',
  pack: 'input',
  creates: START + MAX_WRITES,
  promise: 'Paging through the list while records arrive shows each record once and skips none.',
  consequence: 'A client that pages through your list while new records arrive sees some records twice.',
  question: 'if paging goes wrong while new records arrive',

  needs(resource) {
    const reason = needsCreateAndList(resource)
    if (reason) return reason
    return resource.list!.limitParam ? null : `Your config names no limit parameter for the ${resource.name} list, so badday cannot ask for small pages. Add list.limitParam and this check runs.`
  },

  async run(ctx) {
    const { resource, owner } = ctx
    const spec = resource.list!
    const initial = await createMany(ctx, owner, START)

    const seen = new Map<string, number>()
    const step = pager(spec, PAGE)
    let pages = 0
    let written = 0
    for (; pages < MAX_PAGES; pages++) {
      const sent = await ctx.client.send({ actor: owner, method: 'GET', path: listPath(spec, step.params()) })
      const page = pageOf(sent, spec, resource.name)
      if (!page) throw new Error(`Page ${pages + 1} of the list answered ${statusOf(sent)}, so badday could not finish the walk`)
      for (const row of page.rows) {
        const id = idOf(ctx, row)
        if (id) seen.set(id, (seen.get(id) ?? 0) + 1)
      }
      sent.note = `page ${pages + 1}, ${page.rows.length} ${resource.name}`
      if (pages === 0 && page.rows.length > PAGE * 2) {
        return { verdict: 'not-configured', summary: `Your list returned ${page.rows.length} ${resource.name} when badday asked for pages of ${PAGE}, so it does not page, and there is no paging to test. If the list pages by a different parameter, correct list.limitParam in the config.` }
      }
      if (!step.advance(page)) { pages++; break }
      if (written < MAX_WRITES) {
        await createMany(ctx, owner, PER_PAGE_WRITES)
        written += PER_PAGE_WRITES
        sent.note += `. Then ${PER_PAGE_WRITES} new ${resource.name} arrive`
      }
    }

    const twice = [...seen].filter(([, n]) => n > 1).map(([id]) => id)
    const skipped = initial.filter(id => !seen.has(id))
    const story = `We created ${START} ${resource.name} and read the list in pages of ${PAGE}, while ${written} more arrived.`
    const facts = [
      { label: `${cap(resource.name)} that came back twice`, expected: '0', actual: String(twice.length) },
      { label: `Of the first ${START}, never returned`, expected: '0', actual: String(skipped.length) },
    ]
    if (pages < 2) return { verdict: 'not-configured', facts, summary: `Your list returned everything in one page, though badday asked for pages of ${PAGE}. With one page there is no paging to test.` }
    if ((twice.length || skipped.length) && pagesByNumber(spec)) {
      // Paging by number shifts whenever a record arrives ahead of the reader. That is how it works, not a bug in one route.
      return {
        verdict: 'warning', facts,
        title: 'Your list pages by number, so its pages shift while new records arrive.',
        summary: `${story} ${twice.length} came back twice and ${skipped.length} of the first ${START} never came back. Every list that pages by ${spec.pageParam ? 'page number' : 'offset'} does this when it shows the newest record first. It matters if a client must see each record once, such as an export or a sync.`,
      }
    }
    if (twice.length || skipped.length) {
      return {
        verdict: 'fail', facts,
        title: twice.length ? undefined : 'A client that pages through your list while new records arrive never sees some of the records.',
        summary: `${story} ${twice.length} came back twice and ${skipped.length} of the first ${START} never came back.`,
        fixPrompt: `My list route GET ${spec.path} pages by offset, so its pages shift when new ${resource.name} arrive. A test read the list page by page while new records were created. ${twice.length} records came back twice and ${skipped.length} were never returned.\n\nUse keyset pagination. Sort by a column that never changes and is unique, such as the id or the creation time together with the id. The cursor holds the last value of that column on the page, and the next page is every row after it. Do not use OFFSET.`,
      }
    }
    return { verdict: 'pass', facts, summary: `${story} No record came back twice, and none of the first ${START} was missing.` }
  },
}
