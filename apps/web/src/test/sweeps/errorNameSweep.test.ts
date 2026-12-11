import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * ARCHITECTURAL SWEEP — exception `name` must be a quoted literal.
 * Telemetry reports `err.name` (never the message); a computed name would smuggle data into that field.
 */

const ROOT = new URL('../../../../../', import.meta.url).pathname
const SCANNED = ['apps/web/src', 'apps/sync-api/src', 'packages']
const SELF = 'apps/web/src/test/sweeps/errorNameSweep.test.ts'

/** Non-literal assignments allowed here. Empty by design. */
const ALLOWLIST: Record<string, string> = {}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo'])

function sourceFilesUnder(dir: string): string[] {
  const out: string[] = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      out.push(...sourceFilesUnder(join(dir, entry.name)))
    } else if (/\.tsx?$/.test(entry.name)) out.push(join(dir, entry.name))
  }
  return out
}

/** Strips comments: prose quoting the pattern is not an assignment. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * Every `name =` whose RHS is not a plain quoted literal.
 * `=(?!=)` keeps comparisons out (`err.name === '…'` reads, does not write).
 */
function computedNameAssignments(source: string): string[] {
  const out: string[] = []
  const pattern = /(?:^|[^\w.])(?:this|self|err|error|e)\.name\s*=(?!=)\s*([^\n;]+)/g
  for (const match of source.matchAll(pattern)) {
    const rhs = match[1].trim()
    if (/^'[^'\\]*'$/.test(rhs) || /^"[^"\\]*"$/.test(rhs)) continue
    out.push(rhs)
  }
  return out
}

describe('architectural sweep: exception names are literals', () => {
  it('no source computes an exception name', () => {
    const files = SCANNED.flatMap((d) => sourceFilesUnder(join(ROOT, d)))
    // Guards the sweep itself: a walk that finds nothing would pass in silence.
    expect(files.length).toBeGreaterThan(200)

    const seen: string[] = []
    const offenders: string[] = []
    for (const file of files) {
      const rel = relative(ROOT, file)
      if (rel === SELF) continue // this sweep quotes the pattern it hunts for
      const source = code(readFileSync(file, 'utf8'))
      if (source.includes('.name =')) seen.push(rel)
      if (ALLOWLIST[rel]) continue
      for (const rhs of computedNameAssignments(source)) offenders.push(`${rel}: ${rhs}`)
    }

    // Second guard: near-zero matches means the pattern broke, not a clean tree.
    expect(
      seen.length,
      'the sweep found no name assignments at all — it is not looking',
    ).toBeGreaterThan(20)

    expect(
      offenders,
      'An exception name must be a quoted literal. Client telemetry reports `err.name` and ' +
        'never `err.message` precisely because messages carry patient data — a computed name ' +
        'smuggles that data back into a field documented as safe.',
    ).toEqual([])
  })
})
