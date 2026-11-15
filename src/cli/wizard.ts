// The first run with no config. It finds the app, looks for an API description, asks how a
// test user logs in, and writes badday.config.json. It asks in plain words and guesses nothing.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Client } from '../engine/client.ts'
import { buildModel, isLocalHost, UsageError } from '../engine/config.ts'
import { draftFromOpenApi } from '../engine/openapi.ts'
import type { Draft } from '../engine/openapi.ts'
import { probe } from '../learn/probe.ts'
import { PASTE_PROMPT } from './brief.ts'

const PORTS = [3000, 8000, 8080, 5173, 4000, 5000]
const DESCRIPTIONS = ['/openapi.json', '/swagger.json', '/api-docs', '/docs', '/v3/api-docs', '/api/openapi.json']

async function get(baseUrl: string, path: string) {
  const model = buildModel({ baseUrl, actors: { nobody: { headers: {} } }, resources: [] })
  return new Client(model).send({ method: 'GET', path, timeoutMs: 1500, quiet: true })
}

export async function findDescription(baseUrl: string): Promise<{ path: string; doc: Record<string, unknown> } | null> {
  for (const path of DESCRIPTIONS) {
    const { response } = await get(baseUrl, path)
    const doc = response?.body as Record<string, unknown> | undefined
    if (response?.status === 200 && doc && typeof doc === 'object' && (doc.openapi || doc.swagger) && doc.paths) return { path, doc }
  }
  return null
}

/** Returns the path of the config it wrote, or null if the person has to do something first. */
export async function wizard(cwd: string, out: (line?: string) => void = console.log): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (question: string, fallback = '') => (await rl.question(fallback ? `${question} [${fallback}] ` : question + ' ')).trim() || fallback
  try {
    out('No badday config exists in this folder yet. A few questions, then badday writes one.')
    out('To see badday work first, with no app of your own, stop here and run: npx badday demo\n')

    const answering: string[] = []
    for (const port of PORTS) {
      if ((await get(`http://localhost:${port}`, '/')).response) answering.push(`http://localhost:${port}`)
    }
    if (answering.length) out(`Something answers at ${answering.join(' and at ')}.`)
    else out('Nothing answers on the usual local ports. Start your app first, or type its address.')

    let baseUrl = ''
    while (!baseUrl) {
      const typed = await ask('Where is your app running?', answering[0])
      const candidate = /^https?:\/\//.test(typed) ? typed : 'http://' + typed
      let host = ''
      try { host = new URL(candidate).hostname } catch {}
      if (!typed || !host) out('That is not an address. Type one like localhost:3000.')
      else if (!isLocalHost(host)) out(`${host} is not a local address. The wizard only sets up an app on this machine. badday creates records and sends hostile input, and running it against a server you do not own can be illegal.`)
      else if (!(await get(candidate, '/')).response) out(`Nothing answers at ${candidate}. Start your app, then type the address again.`)
      else baseUrl = candidate.replace(/\/$/, '')
    }

    const description = await findDescription(baseUrl)
    if (!description) {
      out(`\nYour app publishes no API description at ${DESCRIPTIONS.slice(0, 4).join(', ')}, so badday cannot learn its routes by itself.`)
      out('\nbadday can learn them by watching. Run this, then use your app as two test users:\n')
      out(`  npx badday record --target ${baseUrl}\n`)
      out('Or your AI coding tool can write the config. Paste this into Cursor, Claude Code or Lovable:\n')
      out('  ' + PASTE_PROMPT + '\n')
      out('Then run npx badday again.')
      return null
    }

    const draft: Draft = draftFromOpenApi(description.doc, baseUrl)
    out(`\nFound an API description at ${description.path}.`)
    if (!draft.config.resources.length) {
      out('It has no route that creates a record, so badday found nothing to test. Paste this into your AI coding tool:\n')
      out('  ' + PASTE_PROMPT)
      return null
    }
    for (const line of draft.found) out('  ' + line)

    const header = Object.keys(draft.config.actors.alice.headers)[0]
    out(`\nbadday needs to act as a test user. It sends the ${header} header on every request.`)
    out(header === 'Authorization' ? 'Log in to your app as a test user and copy the token. Paste it with or without "Bearer".' : `Log in to your app as a test user and copy the value of the ${header} header.`)
    const credential = (label: string, optional: boolean) => ask(`${label}${optional ? ', or press Enter to skip' : ''}:`)
    const format = (value: string) => header === 'Authorization' && !/^\w+ /.test(value) ? 'Bearer ' + value : value
    let first = ''
    while (!first) first = await credential('Token of the first test user', false)
    out('\nA second user lets badday test if one user can reach the data of another. Without one, those checks report "not tested".')
    const second = await credential('Token of a second, different test user', true)
    draft.config.actors = { alice: { headers: { [header]: format(first) } }, ...(second ? { bob: { headers: { [header]: format(second) } } } : {}) }

    // A description names the routes. The running backend shows the shapes: the wrapper, the id and the paging.
    out('\nChecking the draft against your running app, with 2 test records per resource:')
    const probed = await probe(draft.config)
    for (const line of probed.notes) out('  - ' + line)
    draft.questions.push(...probed.open)

    const file = resolve(cwd, 'badday.config.json')
    writeFileSync(file, JSON.stringify(draft.config, null, 2) + '\n')
    out(`\nWrote ${file}. It holds the tokens you pasted, so keep it out of git.`)
    const open = draft.questions.filter(q => !q.startsWith('Fill in the credentials'))
    if (open.length) {
      out('badday could not work out everything from the description:')
      for (const question of open) out('  - ' + question)
    }
    return file
  } catch (err) {
    if (err instanceof UsageError) throw err
    // Ctrl+D or a closed input ends the questions.
    throw new UsageError('The setup stopped before it finished. Run npx badday again, or run npx badday init --agent to let an AI tool write the config.')
  } finally {
    rl.close()
  }
}
