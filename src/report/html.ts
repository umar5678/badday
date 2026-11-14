// Writes the result document into the report template. The page is one self-contained file.
import { readFileSync } from 'node:fs'
import type { Result } from '../engine/types.ts'

// The build puts the template text here. From source, the file next to this one is read.
declare const __BADDAY_TEMPLATE__: string | undefined

const template = (): string => typeof __BADDAY_TEMPLATE__ === 'string'
  ? __BADDAY_TEMPLATE__
  : readFileSync(new URL('./html/template.html', import.meta.url), 'utf8')

export function renderHtml(result: Result): string {
  // "<" is escaped so no response body can close the script element that holds the data.
  const data = JSON.stringify(result).replace(/</g, '\\u003c')
  return template().replace('__BADDAY_RESULT__', () => data)
}
