import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { startBrokenShop } from '../../fixtures/shop-broken/index.ts'
import { startFixedShop } from '../../fixtures/shop-fixed/index.ts'
import { shopConfig } from '../../fixtures/shop/config.ts'
import { checks } from '../checks/index.ts'
import { Client } from '../engine/client.ts'
import { buildModel, UsageError } from '../engine/config.ts'
import { findConfig, loadConfig } from '../engine/load.ts'
import { draftFromOpenApi } from '../engine/openapi.ts'
import { run, VERSION } from '../engine/runner.ts'
import { configSchema, validateConfig } from '../engine/schema.ts'
import type { Problem } from '../engine/schema.ts'
import type { Config, Result } from '../engine/types.ts'
import { renderHtml } from '../report/html.ts'
import { renderTerminal } from '../report/terminal.ts'
import { agentBrief } from './brief.ts'
import { record } from './record.ts'
import { writeSkill } from './skill.ts'
import { wizard } from './wizard.ts'

const HELP = `badday ${VERSION}, give your backend a bad day before production does.

  badday                  run the checks. With no config in this folder, ask a few questions and write one
  badday demo             run every check against a small bundled shop that has every defect
  badday demo --fixed     run them against the same shop with the defects fixed
  badday run              run the checks against the backend in badday.config.json
  badday record --target <url>
                          watch two test users use your app through a local proxy, then write the config
  badday record --har <a.har,b.har>
                          write the config from HAR files exported from the browser, one per user
  badday validate         check the config, and name the path, the problem and the fix for each error
  badday schema           print the JSON Schema of the config
  badday list             print every check and the promise it tests
  badday init --agent     print a brief for a coding agent that writes the config
  badday init --skill     write the Claude Code skill to .claude/skills/badday. --force replaces one
  badday init --from <f>  draft a config from an OpenAPI file or URL, in JSON

Options for record:
  --port <n>              the port of the proxy. 4010 if absent
  --out <file>            where to write the config. badday.config.json if absent
  --force                 replace a config that exists
  --no-probe              do not send test requests to check what was learned

Options for run and demo:
  --config <file>         the config file, if it is not badday.config.json
  --only <names>          run only these checks or packs, separated by commas
  --skip <names>          leave these checks or packs out
  --detail                print the requests and responses of each failure
  --json                  print the result as one compact JSON document: each verdict, its facts and
                          its fix prompt. The requests and responses stay in the HTML report
  --json-full             print the full result, with every request and response, for CI and archives
  --html <file>           where to write the HTML report. badday-report.html if absent
  --no-html               write no HTML report
  --i-own-this-server <hostname>
                          allow a host that is not local. badday creates records and sends
                          hostile input. Running it against a server you do not own can be illegal

Exit codes: 0 no check failed, 1 a check failed, 2 the config or the target is not usable.
`

const VALUE_FLAGS = ['--config', '--only', '--skip', '--html', '--from', '--i-own-this-server', '--base-url', '--target', '--port', '--har', '--out']
const SWITCHES = ['--agent', '--detail', '--fixed', '--force', '--help', '--json', '--json-full', '--no-html', '--no-probe', '--skill', '--version']

interface Args { command: string | undefined; flags: Record<string, string | true> }

function parse(argv: string[]): Args {
  const flags: Record<string, string | true> = {}
  let command: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      if (command) throw new UsageError(`badday does not know what to do with "${arg}". Run badday help.`)
      command = arg
      continue
    }
    const [name, inline] = arg.split(/=(.*)/s)
    if (!VALUE_FLAGS.includes(name) && !SWITCHES.includes(name)) throw new UsageError(`badday has no option "${name}". Run badday help for the options.`)
    if (inline !== undefined) flags[name] = inline
    else if (VALUE_FLAGS.includes(name) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[name] = argv[++i]
    else flags[name] = true
  }
  return { command, flags }
}

const text = (flags: Args['flags'], name: string) => typeof flags[name] === 'string' ? flags[name] as string : undefined
const names = (flags: Args['flags'], name: string) => text(flags, name)?.split(',').map(n => n.trim()).filter(Boolean)

function printProblems(file: string, problems: Problem[]) {
  console.error(`${file} has ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}.\n`)
  for (const p of problems) console.error(`${p.path || 'the config'}\n  problem  ${p.problem}\n  fix      ${p.fix}\n`)
}

async function readValidConfig(flags: Args['flags']): Promise<{ file: string; config: Config } | null> {
  const file = findConfig(text(flags, '--config'))
  if (!file) return null
  const config = await loadConfig(file)
  const problems = validateConfig(config)
  if (problems.length) {
    printProblems(file, problems)
    throw new UsageError('Correct the config and run badday again. "badday validate" checks it without a run.')
  }
  return { file, config: config as Config }
}

/** A host that is not local needs the flag and the hostname, typed by a person or passed with the flag. */
async function confirmRemote(config: Config, flags: Args['flags']): Promise<boolean> {
  const flag = flags['--i-own-this-server']
  if (!flag) return false
  const host = buildModel(config).base.hostname
  if (flag === host) return true
  if (!process.stdin.isTTY) throw new UsageError(`Pass the hostname with the flag, as --i-own-this-server ${host}, to confirm that this server is yours.`)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const typed = await rl.question(`badday will create records on ${host} and send it hostile input. Type the hostname to confirm that this server is yours: `)
  rl.close()
  if (typed.trim() !== host) throw new UsageError('The hostname does not match. badday did not run.')
  return true
}

/** What an agent needs to act on a run. The requests and responses stay in the HTML report and in --json-full. */
function compact(result: Result, report: string | null) {
  const count = (verdict: string) => result.checks.filter(c => c.verdict === verdict).length
  return {
    report, tool: result.tool, target: result.target, durationMs: result.durationMs, records: result.records,
    counts: { fail: count('fail'), warning: count('warning'), 'not-configured': count('not-configured'), pass: count('pass') },
    checks: result.checks.map(c => ({
      id: c.id, pack: c.pack, verdict: c.verdict, title: c.title, summary: c.summary,
      facts: c.evidence?.facts.length ? c.evidence.facts : undefined, fixPrompt: c.fixPrompt,
    })),
  }
}

async function execute(config: Config, flags: Args['flags'], target: string, allowRemote: boolean): Promise<number> {
  const full = !!flags['--json-full']
  const json = full || !!flags['--json']
  const result: Result = await run(config, {
    checks, allowRemote, only: names(flags, '--only'), skip: names(flags, '--skip'),
    onPlan: plan => { if (!json) console.log(`Running ${plan.checks} ${plan.checks === 1 ? 'check' : 'checks'} against ${target}. They create at most ${plan.records} records.\n`) },
  })
  const htmlFile = flags['--no-html'] ? null : resolve(text(flags, '--html') ?? 'badday-report.html')
  if (htmlFile) writeFileSync(htmlFile, renderHtml(result))
  if (json) console.log(JSON.stringify(full ? { report: htmlFile, ...result } : compact(result, htmlFile), null, 2))
  else {
    process.stdout.write(renderTerminal(result, { color: process.stdout.isTTY && !process.env.NO_COLOR, width: process.stdout.columns, detail: !!flags['--detail'] }))
    if (htmlFile) console.log(`\nThe full report, with every request and a fix prompt for each failure: ${htmlFile}`)
  }
  return result.checks.some(c => c.verdict === 'fail') ? 1 : 0
}

async function demo(flags: Args['flags']): Promise<number> {
  const shop = await (flags['--fixed'] ? startFixedShop() : startBrokenShop())
  try {
    return await execute(shopConfig(shop.url), flags, flags['--fixed'] ? 'the demo shop, with its defects fixed' : 'the demo shop, which has every defect', false)
  } finally {
    await shop.close()
  }
}

async function runCommand(flags: Args['flags'], canAsk: boolean): Promise<number> {
  let loaded = await readValidConfig(flags)
  if (!loaded) {
    if (!canAsk || !process.stdin.isTTY) {
      throw new UsageError('No badday.config.json exists in this folder. Run "npx badday record --target <address of your backend>" to let badday learn it from your app in use, "npx badday" in a terminal for the questions, "npx badday init --agent" to let a coding agent write it, or "npx badday demo" to see badday work with no setup.')
    }
    if (!await wizard(process.cwd())) return 2
    console.log()
    loaded = await readValidConfig(flags)
  }
  return execute(loaded!.config, flags, loaded!.config.baseUrl, await confirmRemote(loaded!.config, flags))
}

async function validate(flags: Args['flags']): Promise<number> {
  const file = findConfig(text(flags, '--config'))
  if (!file) throw new UsageError('No badday.config.json exists in this folder. Write one, or pass --config <file>.')
  const problems = validateConfig(await loadConfig(file))
  if (flags['--json']) console.log(JSON.stringify({ file, valid: !problems.length, problems }, null, 2))
  else if (problems.length) printProblems(file, problems)
  else console.log(`${file} is valid. Run badday to test the backend.`)
  return problems.length ? 2 : 0
}

async function init(flags: Args['flags']): Promise<number> {
  if (flags['--agent']) { process.stdout.write(agentBrief()); return 0 }
  if (flags['--skill']) return writeSkill(!!flags['--force'])
  const from = text(flags, '--from')
  if (!from) throw new UsageError('Run "badday init --agent" for the brief, "badday init --skill" for the Claude Code skill, or "badday init --from <OpenAPI file or URL>" for a draft config.')
  const baseUrl = text(flags, '--base-url') ?? (/^https?:\/\//.test(from) ? new URL(from).origin : 'http://localhost:3000')
  let raw: string
  if (/^https?:\/\//.test(from)) {
    const url = new URL(from)
    const model = buildModel({ baseUrl: url.origin, actors: { nobody: { headers: {} } }, resources: [] })
    const sent = await new Client(model).send({ method: 'GET', path: url.pathname + url.search })
    if (sent.response?.status !== 200) throw new UsageError(`GET ${from} answered ${sent.response?.status ?? sent.error}. Check the address of the OpenAPI description.`)
    raw = sent.response.text
  } else {
    try { raw = readFileSync(resolve(from), 'utf8') } catch { throw new UsageError(`No file exists at ${resolve(from)}.`) }
  }
  let doc: Record<string, unknown>
  try { doc = JSON.parse(raw) } catch { throw new UsageError(`${from} is not JSON. badday reads OpenAPI in JSON only. Convert a YAML file to JSON first.`) }
  const draft = draftFromOpenApi(doc, baseUrl)
  console.log(JSON.stringify(draft.config, null, 2))
  console.error(`\nThis is a draft. Save it as badday.config.json, then finish it:`)
  for (const question of draft.questions) console.error('  - ' + question)
  console.error('Then run "badday validate".')
  return 0
}

function list(): number {
  let pack = ''
  for (const check of checks) {
    if (check.pack !== pack) { pack = check.pack; console.log(`\n${pack}`) }
    console.log(`  ${check.name.padEnd(26)}${check.promise}`)
  }
  return 0
}

async function main(): Promise<number> {
  const { command, flags } = parse(process.argv.slice(2))
  if (flags['--version']) { console.log(VERSION); return 0 }
  if (flags['--help'] || command === 'help') { process.stdout.write(HELP); return 0 }
  switch (command) {
    case undefined: return runCommand(flags, true)
    case 'run': return runCommand(flags, false)
    case 'demo': return demo(flags)
    case 'validate': return validate(flags)
    case 'schema': console.log(JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#', title: 'badday config', ...configSchema }, null, 2)); return 0
    case 'list': return list()
    case 'init': return init(flags)
    case 'record': return record({ target: text(flags, '--target'), port: text(flags, '--port') ? Number(text(flags, '--port')) : undefined, har: names(flags, '--har'), out: text(flags, '--out'), force: !!flags['--force'], probe: !flags['--no-probe'] })
    default: throw new UsageError(`badday has no command "${command}". Run badday help.`)
  }
}

main().then(
  code => { process.exitCode = code },
  err => {
    console.error(err instanceof UsageError ? err.message : err)
    process.exitCode = 2
  },
)
