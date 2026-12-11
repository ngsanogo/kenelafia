/**
 * Every `node dist/….js` an operator is told to run against the server image names a file the build
 * actually emits.
 *
 * The build maps `src/<path>.ts` to `dist/<path>.js` (`tsconfig.build.json`). A runbook naming a
 * path that moved dies on "Cannot find module" only in the image, since a stale local `dist/` hides
 * it — and the Art. 17 re-apply step of a restore is the worst place to find out.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const SERVER = join(ROOT, 'apps/sync-api')

/** `node dist/x.js`, `'node', 'dist/x.js'`, `["node", "dist/x.js"]`, `--entrypoint node <service> dist/x.js`. */
const COMMAND = /\bnode(?:['"]?\s*,\s*['"]|\s+(?:[\w-]+\s+)?)(dist\/[\w./-]+\.js)/g

function documentedEntrypoints(text: string): string[] {
  return [...text.matchAll(COMMAND)].map((m) => m[1])
}

/** Files that tell someone how to run the server image: everything but the PWA and the packages. */
function inScope(file: string): boolean {
  if (file.startsWith('apps/web/') || file.startsWith('packages/')) return false
  if (file.startsWith('docs/testing/')) return false
  return /\.(md|ts|mjs|sh|ya?ml|json)$|(^|\/)Dockerfile$|^\.env[\w.]*\.example$/.test(file)
}

function references(): { file: string; target: string }[] {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
  return tracked
    .filter((file) => file && inScope(file) && !file.endsWith('.test.ts'))
    .flatMap((file) =>
      documentedEntrypoints(readFileSync(join(ROOT, file), 'utf8')).map((target) => ({
        file,
        target,
      })),
    )
}

describe('documented server entry points', () => {
  it('recognises each way a command is written', () => {
    expect(
      documentedEntrypoints(
        [
          'exec sync-api node dist/crypto/rekeyCli.js',
          "command: ['node', 'dist/db/migrate.js']",
          'CMD ["node", "dist/index.js"]',
          'run --rm --entrypoint node sync-api dist/sites/erasureLedgerReapplyCli.js',
        ].join('\n'),
      ),
    ).toEqual([
      'dist/crypto/rekeyCli.js',
      'dist/db/migrate.js',
      'dist/index.js',
      'dist/sites/erasureLedgerReapplyCli.js',
    ])
  })

  it('builds src/ into dist/, the mapping the check below relies on', () => {
    const build = readFileSync(join(SERVER, 'tsconfig.build.json'), 'utf8')

    expect(build).toMatch(/"rootDir":\s*"src"/)
    expect(build).toMatch(/"outDir":\s*"dist"/)
  })

  it('names, for every command, a source file the build turns into that path', () => {
    const found = references()
    const missing = found
      .filter(
        ({ target }) =>
          !existsSync(join(SERVER, target.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts'))),
      )
      .map(({ file, target }) => `${file}: ${target}`)

    // A floor, not an equality: the restore, rotation, extract, migrate and start commands at least.
    expect(found.length).toBeGreaterThanOrEqual(8)
    expect(missing).toEqual([])
  })
})
