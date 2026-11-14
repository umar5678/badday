// Finds and reads the config file.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { UsageError } from './config.ts'

export const CONFIG_NAMES = ['badday.config.json', 'badday.config.mjs', 'badday.config.js', 'badday.config.ts']

/** The path of the config: the one the user named, or the first default name that exists. Null if there is none. */
export function findConfig(named: string | undefined, cwd = process.cwd()): string | null {
  if (named) {
    const file = resolve(cwd, named)
    if (!existsSync(file)) throw new UsageError(`No file exists at ${file}. Correct the path after --config.`)
    return file
  }
  return CONFIG_NAMES.map(n => resolve(cwd, n)).find(existsSync) ?? null
}

/** The content of the config file, not yet validated. */
export async function loadConfig(file: string): Promise<unknown> {
  if (file.endsWith('.json')) {
    try { return JSON.parse(readFileSync(file, 'utf8')) } catch (err) {
      throw new UsageError(`${file} is not valid JSON: ${(err as Error).message}. Correct the file, or let "badday init --agent" guide an AI tool to write it.`)
    }
  }
  try {
    const loaded = await import(pathToFileURL(file).href)
    return loaded.default ?? loaded.config
  } catch (err) {
    const hint = file.endsWith('.ts') ? ' A .ts config needs Node 22.18 or later. Use badday.config.json or badday.config.mjs on older versions.' : ''
    throw new UsageError(`badday could not load ${file}: ${(err as Error).message}.${hint}`)
  }
}
