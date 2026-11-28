// Writes the Claude Code skill of badday into the project, so a coding agent finds it without a prompt.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { UsageError } from '../engine/config.ts'

// The build puts the skill text here. From source, the file in agents/skill is read.
declare const __BADDAY_SKILL__: string | undefined

export const skillText = (): string => typeof __BADDAY_SKILL__ === 'string'
  ? __BADDAY_SKILL__
  : readFileSync(new URL('../../agents/skill/badday/SKILL.md', import.meta.url), 'utf8')

export function writeSkill(force: boolean): number {
  const file = resolve('.claude/skills/badday/SKILL.md')
  if (existsSync(file) && !force) throw new UsageError(`${relative(process.cwd(), file)} exists. Pass --force to replace it.`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, skillText())
  console.log(`Wrote ${relative(process.cwd(), file)}. Claude Code now runs badday when you ask it to test this backend.`)
  return 0
}
