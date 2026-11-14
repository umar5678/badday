// Shared by the test and status scripts.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const proofPath = join(root, '.badday/proof.json')

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)])
}

/** One hash over every file of src and fixtures. A proof counts only for the code it ran on. */
export function sourceHash() {
  const hash = createHash('sha256')
  for (const file of ['src', 'fixtures'].flatMap(d => walk(join(root, d))).sort()) {
    hash.update(relative(root, file)).update(readFileSync(file))
  }
  return hash.digest('hex').slice(0, 16)
}

/** The checks that exist as files, as [pack, name] pairs. */
export function checkFiles() {
  const dir = join(root, 'src/checks')
  return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(pack =>
    readdirSync(join(dir, pack.name)).filter(f => f.endsWith('.ts')).map(f => [pack.name, f.slice(0, -3)]))
}
