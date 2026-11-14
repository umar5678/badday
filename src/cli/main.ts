import { startBrokenShop } from '../../fixtures/shop-broken/index.ts'
import { startFixedShop } from '../../fixtures/shop-fixed/index.ts'
import { shopConfig } from '../../fixtures/shop/config.ts'
import { checks } from '../checks/index.ts'
import { UsageError } from '../engine/config.ts'
import { run } from '../engine/runner.ts'
import { renderTerminal } from '../report/terminal.ts'

const HELP = `badday, give your backend a bad day before production does.

  badday demo           run every check against a small shop with known defects
  badday demo --fixed   run them against the same shop with the defects fixed
  --json                print the result as one JSON document
`

async function demo(args: string[]): Promise<number> {
  const json = args.includes('--json')
  const shop = await (args.includes('--fixed') ? startFixedShop() : startBrokenShop())
  try {
    const result = await run(shopConfig(shop.url), {
      checks,
      onPlan: plan => { if (!json) console.log(`Running ${plan.checks} ${plan.checks === 1 ? 'check' : 'checks'} against the demo shop. They create at most ${plan.records} records.\n`) },
    })
    if (json) console.log(JSON.stringify(result, null, 2))
    else process.stdout.write(renderTerminal(result, { color: process.stdout.isTTY && !process.env.NO_COLOR, width: process.stdout.columns }))
    return result.checks.some(c => c.verdict === 'fail') ? 1 : 0
  } finally {
    await shop.close()
  }
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'demo') return demo(args)
  process.stdout.write(HELP)
  return command === undefined || command === 'help' || command === '--help' ? 0 : 2
}

main().then(
  code => { process.exitCode = code },
  err => {
    console.error(err instanceof UsageError ? err.message : err)
    process.exitCode = 2
  },
)
