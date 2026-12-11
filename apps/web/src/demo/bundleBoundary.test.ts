import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * ARCHITECTURAL SWEEP — demonstration fixtures never reach the production entry chunk.
 *
 * The demo dataset is ~4 300 lines of synthetic patients, life stories and clinical paths. A runtime
 * condition (`isDemoBootstrapEnabled()`) guarding only its EXECUTION is not a bundle boundary:
 * Rollup cannot drop a statically reachable module, so a static import would ship the fixtures to
 * every clinician before the first screen.
 *
 * `import()` IS the boundary, and it is one character away from being undone: a single
 * `import { seedDemoData } from '@/demo/demoSeed'` anywhere puts all of it back, silently and
 * with no test going red. This sweep is what makes that loud.
 */

const SRC = new URL('..', import.meta.url).pathname

/** Heavy demo modules. `@/demo/config` is absent on purpose: flags and types only, no fixtures. */
const HEAVY = [
  '@/demo/bootstrap',
  '@/demo/demoSeed',
  '@/demo/demoShowcaseTen',
  '@/demo/demoExhaustiveCoverage',
  '@/demo/demoLifeStories',
  '@/demo/demoLifeStorySeed',
  '@/demo/demoClinicalPaths',
  '@/demo/demoLongitudinal',
  '@kenelafia/domain/demoData',
]

/** The single sanctioned door, plus the demo modules' own internal imports. */
const ALLOWED_PREFIXES = ['demo/', 'domain/demoData.ts']

function sourceFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFilesUnder(full))
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

/** Strips comments: this file names the modules it hunts for, and so do the doc comments. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('architectural sweep: demo fixtures stay out of the entry chunk', () => {
  it('no production module imports demo fixtures STATICALLY', () => {
    const files = sourceFilesUnder(SRC)
    // Guards the sweep itself: a walk that finds nothing would pass in silence.
    expect(files.length).toBeGreaterThan(200)

    const offenders: string[] = []
    for (const file of files) {
      const rel = relative(SRC, file)
      if (ALLOWED_PREFIXES.some((p) => rel.startsWith(p))) continue
      const source = code(readFileSync(file, 'utf8'))
      for (const mod of HEAVY) {
        // `import … from 'x'` is static; `import('x')` is the boundary and is fine.
        const staticImport = new RegExp(`from\\s+['"]${mod.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&')}['"]`)
        if (staticImport.test(source)) offenders.push(`${rel} → ${mod}`)
      }
    }

    expect(
      offenders,
      'Demo fixtures must be reached through `@/demo/lazy` (dynamic `import()`), never a static ' +
        'import: a static one is statically reachable, so Rollup puts ~4 300 lines of synthetic ' +
        'patients back into the chunk every clinician downloads before the first screen.',
    ).toEqual([])
  })

  it('the lazy door exists and uses dynamic import, not a re-export', () => {
    const lazy = readFileSync(join(SRC, 'demo/lazy.ts'), 'utf8')
    expect(lazy).toContain("import('./bootstrap')")
    expect(lazy).toContain("import('@/demo/demoSeed')")
    // A re-export would defeat the whole point by making the module statically reachable again.
    expect(code(lazy)).not.toMatch(/export\s+\*\s+from/)
  })
})
