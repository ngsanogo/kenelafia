import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every suite and bench must build repositories with a key provider: `makeRepositories(db)` alone
 * encrypts nothing, and a suite that only passes under cleartext is not a product test.
 *
 * To fix a failure, hand over a key:
 *   const kp = new SessionKeyProvider()
 *   kp.setDek(await importDek(generateDek()))
 *   repos = makeRepositories(db, kp)
 * To test a locked vault, pass a `SessionKeyProvider` holding no DEK — never omit the argument.
 * Benches pass `{ allowCleartextWrites: true }`.
 */

/**
 * Suites that legitimately build key-less repositories — each one exercises the cleartext path
 * rather than being blind to it. Any addition here has to justify itself in review.
 */
const ALLOWLIST: Record<string, string> = {
  'repo/repository.test.ts':
    'tests the repository itself: SealingRequiredError on bare makeRepositories(db), plus allowCleartextWrites cases',
}

/**
 * True when the source builds repositories with a single argument, i.e. no key provider, i.e.
 * repositories that encrypt nothing.
 *
 * Counts parentheses rather than matching a shape, because a regex for `makeRepositories(db)`
 * misses `makeRepositories(openDb(name))`.
 */
function buildsKeylessRepositories(source: string): boolean {
  const NEEDLE = 'makeRepositories('
  for (let at = source.indexOf(NEEDLE); at !== -1; at = source.indexOf(NEEDLE, at + 1)) {
    let depth = 0
    let topLevelComma = false
    for (let i = at + NEEDLE.length - 1; i < source.length; i++) {
      const c = source[i]
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') {
        depth--
        if (depth === 0) return !topLevelComma || buildsKeylessRepositories(source.slice(i))
      } else if (c === ',' && depth === 1) topLevelComma = true
    }
  }
  return false
}

const SRC = new URL('..', import.meta.url).pathname
const SELF = 'repo/sealedByDefault.test.ts'

/**
 * CLI benches (`pnpm sync:demo`, `pnpm sync:simulate`) live outside `src/`, so this sweep also
 * walks `scripts/` to catch them.
 */
const SCRIPTS = new URL('../../scripts/', import.meta.url).pathname

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.turbo'])

function filesUnder(dir: string, match: RegExp): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(full, match))
    else if (match.test(entry.name)) out.push(full)
  }
  return out
}

/** Every file the sweep judges, as `[displayPath, absolutePath]`. */
function sweptFiles(): [string, string][] {
  return [
    ...filesUnder(SRC, /\.test\.tsx?$/).map((f): [string, string] => [relative(SRC, f), f]),
    ...filesUnder(SCRIPTS, /\.ts$/).map((f): [string, string] => [`scripts/${relative(SCRIPTS, f)}`, f]),
  ]
}

/** Strips block and line comments: a prose mention of `makeRepositories(db)` is not a call. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('architectural sweep: suites and benches build SEALED repositories', () => {
  it('no test file and no CLI bench builds repositories without a key provider', () => {
    const files = sweptFiles()
    // Guards the sweep itself: a walk that finds nothing would pass in silence.
    expect(files.length).toBeGreaterThan(100)
    // And guards the `scripts/` root specifically: a broken path there would still clear the count
    // above on the strength of `src/` alone.
    expect(files.filter(([rel]) => rel.startsWith('scripts/')).length).toBeGreaterThan(2)

    const offenders: string[] = []
    for (const [rel, file] of files) {
      if (rel === SELF) continue // this sweep quotes the pattern it hunts for
      if (ALLOWLIST[rel]) continue
      if (buildsKeylessRepositories(code(readFileSync(file, 'utf8')))) offenders.push(rel)
    }

    expect(
      offenders,
      'These build repositories with no DEK, so nothing is encrypted and every sealed field reads ' +
        'back off the raw row: they are green no matter what the product does. Pass a ' +
        'SessionKeyProvider carrying a DEK (`cliKeyProvider()` in the benches) — or, if the file is ' +
        'genuinely ABOUT cleartext rows, add it to ALLOWLIST with a reason.',
    ).toEqual([])
  })

  it('every allowlisted suite still exists and still needs its exemption', () => {
    // An allowlist entry that no longer matches anything silently widens the exemption for
    // whatever file next takes that path.
    for (const [rel, reason] of Object.entries(ALLOWLIST)) {
      const source = code(readFileSync(join(SRC, rel), 'utf8'))
      expect(
        buildsKeylessRepositories(source),
        `${rel} no longer builds key-less repositories: drop its ALLOWLIST entry (${reason})`,
      ).toBe(true)
    }
  })
})
