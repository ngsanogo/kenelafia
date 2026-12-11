import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Architectural sweep — a component turns a local read into render state through `useLoadable`,
 * never through its own `setLoadError` / `setLoadFailed` state.
 *
 * Why this exists. A hand-rolled shape (`try { … setLoadError(null) } catch { setLoadError(…) }`)
 * tends to drift: an error cleared before the retry is awaited (the empty copy flashes for the
 * length of the retry), a missing stale-response guard (a slow read for the previous patient or
 * week lands under the current one), a failure that sets `[]` and renders the alert and "nothing
 * here" together. `useLoadable` holds those rules once; this sweep is what keeps them from being
 * hand-rolled again.
 *
 * What it matches: a React state setter named `set…LoadError` or `set…LoadFailed`, in a non-test
 * source file under `src/ui`. That is the signature of the shape above; a form's submit `error`
 * state (`setError`) is a different thing — a write failing, not a read — and is not matched.
 */

const UI_DIR = new URL('..', import.meta.url).pathname
const APP_ROOT = new URL('../../../', import.meta.url).pathname
const HAND_ROLLED = /\bset\w*Load(?:Error|Failed)\b/

/**
 * Remaining exceptions, each with its reason. An entry that no longer matches is itself a failure
 * below, so an exemption cannot outlive the code it excused.
 */
const ALLOWLIST: Record<string, string> = {}

function sourceFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...sourceFilesUnder(join(dir, entry.name)))
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

/** Strips comments: prose quoting the pattern (like this file's own header) is not state. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function offenders(files: readonly string[]): string[] {
  return files
    .filter((file) => HAND_ROLLED.test(withoutComments(readFileSync(file, 'utf8'))))
    .map((file) => relative(APP_ROOT, file))
}

describe('no hand-rolled load-error state in src/ui (#67)', () => {
  const files = sourceFilesUnder(UI_DIR)
  const found = offenders(files)

  it('sweeps the UI tree it claims to — an empty sweep is blind, not clean', () => {
    expect(
      files.length,
      'sweep found almost nothing — it is not looking where it thinks',
    ).toBeGreaterThan(100)
  })

  it('finds no setLoadError / setLoadFailed outside the reasoned allow-list', () => {
    const unexpected = found.filter((file) => !(file in ALLOWLIST))
    expect(
      unexpected,
      'read through useLoadable (src/ui/useLoadable.ts) and render loadError with LoadErrorCard or QueueBody',
    ).toEqual([])
  })

  it('keeps no stale exemption: every allow-listed file still needs its entry', () => {
    const stale = Object.keys(ALLOWLIST).filter((file) => !found.includes(file))
    expect(stale, 'remove the entry — the file no longer hand-rolls its load error').toEqual([])
  })
})
