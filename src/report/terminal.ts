// The plain terminal view: the sentence, the failures with their evidence, then one line per pack.
import type { CheckResult, Result, Verdict } from '../engine/types.ts'

const LABEL: Record<Verdict, string> = { 'fail': 'BROKEN', 'warning': 'WARNING', 'not-configured': 'NOT TESTED', 'pass': 'KEPT' }
const WORD: Record<Verdict, string> = { 'fail': 'broken', 'warning': 'warning', 'not-configured': 'not tested', 'pass': 'kept' }
const COLOR: Record<Verdict, number> = { 'fail': 31, 'warning': 33, 'not-configured': 90, 'pass': 32 }
const ORDER: Verdict[] = ['fail', 'warning', 'not-configured', 'pass']
const SHOWN_EXCHANGES = 6
const PAD = ' '.repeat(12)

export function headline(checks: CheckResult[]): string {
  const n = (v: Verdict) => checks.filter(c => c.verdict === v).length
  const parts = [n('fail') ? `${n('fail')} ${n('fail') === 1 ? 'promise' : 'promises'} broken` : 'No promises broken', `${n('pass')} kept`]
  if (n('warning')) parts.push(`${n('warning')} ${n('warning') === 1 ? 'warning' : 'warnings'}`)
  if (n('not-configured')) parts.push(`${n('not-configured')} not tested`)
  return parts.join(', ') + '.'
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(' ')) {
      if (line && line.length + word.length + 1 > width) { lines.push(line); line = word } else line = line ? line + ' ' + word : word
    }
    lines.push(line)
  }
  return lines
}

/**
 * `detail` adds the requests of each failure. Fix prompts print with `detail`, or when at most
 * 3 checks failed. With more, the terminal would be a wall of text, and the HTML report holds them.
 */
export function renderTerminal(result: Result, opts: { color?: boolean; width?: number; detail?: boolean } = {}): string {
  const failures = result.checks.filter(c => c.verdict === 'fail').length
  const prompts = opts.detail || failures <= 3
  const paint = (code: number, text: string) => opts.color ? `\x1b[${code}m${text}\x1b[0m` : text
  // Some terminals report a width of 0. Anything under 60 columns is treated as unknown.
  const width = Math.min(opts.width && opts.width >= 60 ? opts.width : 100, 110) - PAD.length
  const out: string[] = []

  out.push(paint(1, 'badday ' + result.tool.version) + '  ' + result.target, '', paint(1, headline(result.checks)), '')

  for (const verdict of ORDER.slice(0, 3)) {
    for (const check of result.checks.filter(c => c.verdict === verdict)) {
      const [first, ...rest] = wrap(check.title, width)
      out.push(paint(COLOR[verdict], paint(1, LABEL[verdict].padEnd(PAD.length))) + paint(1, first), ...rest.map(l => PAD + paint(1, l)))
      out.push(...wrap(check.summary, width).map(l => PAD + l))
      out.push(PAD + paint(90, `${check.id}, ${check.pack} pack`))
      for (const fact of check.evidence?.facts ?? []) {
        out.push('', PAD + fact.label, PAD + `  a correct backend  ${fact.expected}`, PAD + '  your backend       ' + paint(COLOR[verdict], fact.actual))
      }
      const exchanges = opts.detail ? check.evidence?.exchanges ?? [] : []
      if (exchanges.length) out.push('')
      for (const x of exchanges.slice(0, SHOWN_EXCHANGES)) {
        const status = x.response ? String(x.response.status) : 'none'
        out.push(PAD + paint(90, `+${x.at} ms`.padEnd(9) + (x.actor ?? '').padEnd(7)) + `${x.request.method} ${x.request.path}`.padEnd(24) + ' ' + status.padEnd(5) + paint(90, x.note ?? ''))
      }
      if (exchanges.length > SHOWN_EXCHANGES) out.push(PAD + paint(90, `and ${exchanges.length - SHOWN_EXCHANGES} more requests, in the JSON and HTML reports`))
      if (check.fixPrompt && prompts) out.push('', PAD + 'Fix prompt, to paste into your AI coding tool:', ...wrap(check.fixPrompt, width - 2).map(l => PAD + '  ' + paint(90, l)))
      out.push('')
    }
  }

  for (const pack of result.packs) {
    const mine = result.checks.filter(c => c.pack === pack.id)
    const counts = ORDER.map(v => [v, mine.filter(c => c.verdict === v).length] as const).filter(([, n]) => n)
    out.push(pack.title.padEnd(24) + counts.map(([v, n]) => paint(COLOR[v], `${n} ${WORD[v]}`)).join('   '))
  }
  const { created, deleted, left, unidentified } = result.records
  const unnamed = unidentified ? ` ${unidentified} more create ${unidentified === 1 ? 'request' : 'requests'} succeeded without naming a record, so badday could not delete what they made.` : ''
  out.push('', paint(90, `Created ${created} records, deleted ${deleted}${left ? `, left ${left} behind` : ''}.${unnamed} Took ${(result.durationMs / 1000).toFixed(1)} s.`))
  return out.join('\n') + '\n'
}
