// `badday record`: watch two test users use the app, then write the config from what they did.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Client } from '../engine/client.ts'
import { buildModel, isLocalHost, UsageError } from '../engine/config.ts'
import { validateConfig } from '../engine/schema.ts'
import { learn } from '../learn/infer.ts'
import type { Seen } from '../learn/infer.ts'
import { probe } from '../learn/probe.ts'
import { mainOrigin, readHar, startRecorder } from '../learn/record.ts'

export interface RecordOptions { target?: string; port?: number; har?: string[]; out?: string; force?: boolean; probe?: boolean }

const USERS = ['alice', 'bob']
const STEPS = 'Log in, create one record, open it, change it, look at the list, and delete one if the app lets you.'

async function reachable(target: string): Promise<boolean> {
  const model = buildModel({ baseUrl: target, actors: { nobody: { headers: {} } }, resources: [] })
  return !!(await new Client(model).send({ method: 'GET', path: '/', quiet: true, timeoutMs: 3000 })).response
}

function local(target: string): string {
  let url: URL
  try { url = new URL(target) } catch { throw new UsageError(`"${target}" is not an address. Write it like http://localhost:3000.`) }
  if (!isLocalHost(url.hostname)) throw new UsageError(`${url.hostname} is not a local address. badday records and tests an app on this machine only.`)
  return target.replace(/\/$/, '')
}

export async function record(opts: RecordOptions, out: (line?: string) => void = console.log): Promise<number> {
  const file = resolve(opts.out ?? 'badday.config.json')
  if (existsSync(file) && !opts.force) throw new UsageError(`${file} exists already. Pass --force to replace it, or --out <file> to write somewhere else.`)

  let seen: Seen[] = []
  let target: string
  if (opts.har?.length) {
    const docs = opts.har.map(name => {
      try { return JSON.parse(readFileSync(resolve(name), 'utf8')) } catch (err) { throw new UsageError(`badday could not read ${resolve(name)} as a HAR file: ${(err as Error).message}.`) }
    })
    const origin = opts.target ? new URL(local(opts.target)).origin : mainOrigin(docs[0])
    if (!origin) throw new UsageError('The HAR file holds no JSON answer, so badday cannot tell where the backend is. Pass --target <address of the backend>.')
    target = local(origin)
    docs.forEach((doc, i) => {
      try { seen.push(...readHar(doc, USERS[i] ?? 'user' + (i + 1), origin)) } catch (err) { throw new UsageError(`${opts.har![i]}: ${(err as Error).message}.`) }
    })
    out(`Read ${seen.length} requests to ${origin} from ${opts.har.length} HAR ${opts.har.length === 1 ? 'file' : 'files'}.`)
    if (!seen.some(s => s.headers.authorization || s.headers.cookie)) {
      out('None of them carries a login. Browsers leave credentials out of a HAR export unless you allow it: in Chrome, turn on "Allow to generate HAR with sensitive data" in the DevTools settings, then export again.')
    }
  } else {
    if (!opts.target) throw new UsageError('Tell badday where your backend runs, as: badday record --target http://localhost:3000')
    target = local(opts.target)
    if (!await reachable(target)) throw new UsageError(`Nothing answers at ${target}. Start your app, then run badday record again.`)
    const recorder = await startRecorder(target, opts.port ?? 4010)
    out(`badday listens at ${recorder.url} and passes every request on to ${target}.`)
    out(`Point your frontend or your API client at ${recorder.url} in place of ${target}.\n`)
    if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        await rl.question(`Step 1. Use the app as your first test user. ${STEPS}\nPress Enter when you are done. `)
        out(`  ${recorder.count('alice')} requests recorded.`)
        recorder.next('bob')
        await rl.question('\nStep 2. Log out, log in as a second test user, and do the same.\nPress Enter when you are done, or right away if you have one user only. ')
        out(`  ${recorder.count('bob')} requests recorded.\n`)
      } finally { rl.close() }
    } else {
      out(`No terminal is attached, so drive the recording over HTTP:`)
      out(`  the first user sends their requests through ${recorder.url}`)
      out(`  POST ${recorder.url}/__badday/next/bob    starts the second user`)
      out(`  POST ${recorder.url}/__badday/done        ends the recording\n`)
      await recorder.done
    }
    seen = await recorder.stop()
  }

  const learned = learn(seen, target)
  const open = [...learned.open]
  if (!learned.config.resources.length || !Object.keys(learned.config.actors).length) {
    out('badday could not write a config from this recording:')
    for (const line of open) out('  - ' + line)
    return 2
  }
  out('What badday learned:')
  for (const line of learned.notes) out('  - ' + line)

  if (opts.probe !== false && await reachable(target)) {
    out('\nChecking it against the running backend, with 2 test records per resource:')
    const probed = await probe(learned.config)
    for (const line of probed.notes) out('  - ' + line)
    open.push(...probed.open)
  }

  const problems = validateConfig(learned.config)
  for (const p of problems) open.push(`${p.path}: ${p.problem}. ${p.fix}`)
  writeFileSync(file, JSON.stringify(learned.config, null, 2) + '\n')
  out(`\nWrote ${file}. It holds the credentials of your test users, so keep it out of git.`)
  if (open.length) {
    out('\nStill open:')
    for (const line of open) out('  - ' + line)
  }
  out(`\nRun the checks with: npx badday run${opts.out ? ' --config ' + opts.out : ''}`)
  return problems.length ? 2 : 0
}
