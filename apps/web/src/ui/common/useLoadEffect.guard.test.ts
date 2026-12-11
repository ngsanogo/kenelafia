import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Tripwire for the idiom `useLoadEffect` exists to retire: a mount effect whose whole
 * body is `void someLoad()` discards the promise, and the first rejection that races the
 * database's close becomes an unhandled rejection — a red CI run over green tests, and a phantom
 * error banner in production. This sweep keeps the count at zero, because the idiom reads
 * perfectly natural and will be retyped.
 *
 * Matched as the FIRST statement of a `useEffect(() => {` callback, in EITHER flaky shape:
 *  - `void fn()` — a zero-arg call whose promise is fully discarded, and
 *  - `void fn(args).then(…)` — an argument-carrying chain that feeds component state with no
 *    `.catch` (the shape the arg-blind first version missed).
 *
 * Deliberately NOT matched: `void fn(args)` with NO `.then` — that is the shape of a fire-and-
 * forget helper that owns its errors internally (e.g. `logAccessBestEffort`, whose promise never
 * rejects); routing it through `useLoadEffect` would wrongly surface its failures as a banner.
 * Effects that do real work first (a `let alive` guard, subscriptions) are out of scope too — the
 * `{\s*void` anchor requires the void call to be the very first statement.
 *
 * The regex source is assembled from parts so this file cannot match itself.
 */
const BARE_MOUNT_LOAD = new RegExp(
  [
    'useEffect\\(\\s*\\(\\)\\s*=>\\s*\\{\\s*void\\s+',
    // zero-arg `fn()`  OR  `fn(args)…\n.then`. The arg list allows ONE level of nested parens so a
    // nested call argument — `void load(makeKey(db)).then(…)` — cannot close the class early and
    // slip past (the `[^)]*` first cut stopped at the inner `)` and missed exactly that shape).
    '(?:\\w+\\(\\)|[\\w.]+\\((?:[^()]|\\([^()]*\\))*\\)\\s*\\.then)',
  ].join(''),
)

function hasBareMountLoad(source: string): boolean {
  return BARE_MOUNT_LOAD.test(source)
}

function sweep(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sweep(full, out)
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

describe('bare mount-load tripwire', () => {
  it('the detector actually detects — fed a fabricated violation, and the blessed form passes', () => {
    const violation = ['  useEffect(() => {', '    void reload()', '  }, [reload])'].join('\n')
    expect(hasBareMountLoad(violation)).toBe(true)
    // The argument form is the same flaky class — `void load(db)` discards the promise just as
    // surely.
    const argForm = ['  useEffect(() => {', '    void load(db).then(setList)', '  }, [db])'].join('\n')
    expect(hasBareMountLoad(argForm)).toBe(true)
    // A nested call in the argument must not close the arg class early and escape the guard.
    const nestedArg = [
      '  useEffect(() => {',
      '    void load(makeKey(db)).then(setRows)',
      '  }, [db])',
    ].join('\n')
    expect(hasBareMountLoad(nestedArg)).toBe(true)
    expect(hasBareMountLoad('  useLoadEffect(reload)')).toBe(false)
    // A loader that does real work first is NOT the flaky class and must not be flagged.
    expect(hasBareMountLoad('useEffect(() => {\n    let alive = true\n    void load()')).toBe(false)
    // A fire-and-forget helper that owns its errors (no `.then` feeding state) is NOT flagged —
    // routing it through useLoadEffect would wrongly turn its handled failure into a banner.
    const bestEffort = [
      '  useEffect(() => {',
      '    void logAccessBestEffort(db, ev)',
      '  }, [db])',
    ].join('\n')
    expect(hasBareMountLoad(bestEffort)).toBe(false)
  })

  it('no component under src/ reintroduces the bare idiom', () => {
    const src = fileURLToPath(new URL('../../..', import.meta.url))
    const files = sweep(join(src, 'src'))
    // An empty or shrunken scope is a broken guard, not a clean tree.
    expect(files.length).toBeGreaterThan(300)
    // The hook and this guard are the only files allowed to SPELL the idiom: the hook's JSDoc
    // documents what it replaces, and this file feeds the detector a fabricated violation.
    const allowedToQuote = ['useLoadEffect.guard.test.ts', 'useLoadEffect.ts']
    const offenders = files.filter(
      (f) =>
        !allowedToQuote.some((name) => f.endsWith(name)) && hasBareMountLoad(readFileSync(f, 'utf8')),
    )
    expect(offenders).toEqual([])
  })
})
