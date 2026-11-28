// Bundles the CLI to dist/cli.js, with the report template and the Claude Code skill inside it.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './lib.mjs'

const result = await build({
  entryPoints: [join(root, 'src/cli/main.ts')],
  outfile: join(root, 'dist/cli.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
  define: {
    __BADDAY_TEMPLATE__: JSON.stringify(readFileSync(join(root, 'src/report/html/template.html'), 'utf8')),
    __BADDAY_SKILL__: JSON.stringify(readFileSync(join(root, 'agents/skill/badday/SKILL.md'), 'utf8')),
  },
  metafile: true,
})
console.log(`dist/cli.js  ${(Object.values(result.metafile.outputs)[0].bytes / 1024).toFixed(0)} kB`)
