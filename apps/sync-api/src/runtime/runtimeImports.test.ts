/**
 * Every workspace module the server imports for a VALUE resolves, under Node, to compiled
 * JavaScript.
 *
 * The image installs the workspace packages under `node_modules`, where Node refuses to strip
 * TypeScript types (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). An export whose `default`
 * condition names a `.ts` source works in every Vitest run and in `tsc`, and crashes the container
 * at its first import: in a checkout the workspace links resolve outside `node_modules`, so Node
 * strips them there, and nothing local would catch the difference. This reads the server's sources
 * and each package's `exports` instead.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const PACKAGES = fileURLToPath(new URL('../../../../packages/', import.meta.url))

function productionSources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...productionSources(path))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
      out.push(path)
    }
  }
  return out
}

// The import clause holds no quote: `[^'"]` keeps one match from running on across an earlier,
// relative import into the next workspace one, which read a later `import type` as a value import.
const STATIC =
  /(?:^|\n)\s*(?:import|export)\s+(type\s+)?([^'"]*?)\s+from\s+['"](@kenelafia\/[^'"]+)['"]/g
const DYNAMIC = /import\(\s*['"](@kenelafia\/[^'"]+)['"]\s*\)/g

/** Workspace specifiers imported for a value, with the files that import them. */
function valueImports(source: string): string[] {
  const out: string[] = []
  for (const m of source.matchAll(STATIC)) {
    if (m[1]) continue // `import type … from`
    const clause = m[2].trim()
    if (clause.startsWith('{') && clause.endsWith('}')) {
      const names = clause
        .slice(1, -1)
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
      if (names.length > 0 && names.every((n) => n.startsWith('type '))) continue
    }
    out.push(m[3])
  }
  for (const m of source.matchAll(DYNAMIC)) out.push(m[1])
  return out
}

/** What Node loads for a workspace specifier: the `default` (or `import`) target, else null. */
function nodeTarget(specifier: string): string | null {
  const [, pkg, ...rest] = specifier.split('/')
  const manifest = JSON.parse(readFileSync(join(PACKAGES, pkg, 'package.json'), 'utf8')) as {
    exports?: string | Record<string, string | Record<string, string>>
  }
  const sub = rest.length > 0 ? `./${rest.join('/')}` : '.'
  const exports = manifest.exports
  const entry = typeof exports === 'string' ? (sub === '.' ? exports : undefined) : exports?.[sub]
  if (entry === undefined) return null
  return typeof entry === 'string' ? entry : (entry.import ?? entry.default ?? null)
}

describe('the server imports compiled workspace modules only', () => {
  const imports = new Map<string, Set<string>>()
  for (const path of productionSources(SRC)) {
    for (const specifier of valueImports(readFileSync(path, 'utf8'))) {
      const files = imports.get(specifier) ?? new Set<string>()
      files.add(relative(SRC, path))
      imports.set(specifier, files)
    }
  }

  it('finds the imports at all (a blind scan would pass on anything)', () => {
    expect(imports.has('@kenelafia/api-contract')).toBe(true)
    expect(
      valueImports("import type { A } from '@kenelafia/x'\nimport { type B } from '@kenelafia/y'"),
    ).toEqual([])
    expect(valueImports("import {\n  a,\n  type B,\n} from '@kenelafia/z'")).toEqual(['@kenelafia/z'])
  })

  it('reads a type import that follows a relative import as a type import', () => {
    expect(
      valueImports("import { local } from './local.js'\nimport type { A } from '@kenelafia/x'"),
    ).toEqual([])
  })

  it('resolves every value import to JavaScript Node can load from node_modules', () => {
    const raw = [...imports]
      .map(([specifier, files]) => ({ specifier, target: nodeTarget(specifier), files: [...files] }))
      .filter(({ target }) => target === null || target.endsWith('.ts'))
      .map(({ specifier, target, files }) => `${specifier} -> ${target} (${files.join(', ')})`)
    // A new one: give the export a built entry (its package's build script says how).
    expect(raw).toEqual([])
  })
})
