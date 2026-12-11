import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * ARCHITECTURAL SWEEP — browser-bound `console.*` args must be string/template literals only.
 * Exceptions go through `@/telemetry/consoleSafe` (sole exemption). Does not judge interpolations;
 * `toErrorNameBucket` / `noPhi.test.ts` cover content.
 */

const ROOT = new URL('../../../../../', import.meta.url).pathname

/** Everything that ends up in a browser bundle. `apps/web/scripts` is CLI and excluded on purpose. */
const SCANNED = ['apps/web/src', 'packages/core/src']

/** Sole sanctioned console owner. */
const SANCTIONED = 'apps/web/src/telemetry/consoleSafe.ts'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo'])

/**
 * Identifiers that name a caught exception. Word-bounded: `ev.code` / `detail` OK; `err`/`e` not.
 * `'[ErrorBoundary]'` does not match (no word boundary after `Error` in `ErrorBoundary`).
 */
const ERROR_IDENTIFIER = /(^|[^A-Za-z0-9_$])(err|error|e|ex|exception|reason)($|[^A-Za-z0-9_$])/i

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
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

/** Strips block comments and whole-line `//` comments: prose quoting the pattern is not a call. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * Argument text of the call whose `(` sits at `open`, tracking quote state so a paren inside a
 * string does not end the scan early. Returns null when the parentheses never balance.
 */
function argumentText(source: string, open: number): string | null {
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < source.length; i++) {
    const ch = source[i]
    if (quote !== null) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  return null
}

/** Top-level commas only — a comma inside a string, an object or a call is not a separator. */
function splitArguments(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote !== null) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth--
    else if (ch === ',' && depth === 0) {
      out.push(text.slice(start, i))
      start = i + 1
    }
  }
  out.push(text.slice(start))
  return out.map((a) => a.trim()).filter((a) => a.length > 0)
}

/** True when the argument is one string or template literal and nothing else. */
function isLiteral(arg: string): boolean {
  return /^'[\s\S]*'$/.test(arg) || /^"[\s\S]*"$/.test(arg) || /^`[\s\S]*`$/.test(arg)
}

interface Offence {
  file: string
  call: string
  why: string
}

function offences(rel: string, source: string): Offence[] {
  const found: Offence[] = []
  const pattern = /console\s*\.\s*(?:error|warn|info|log|debug|trace)\s*\(/g
  for (const match of source.matchAll(pattern)) {
    const open = match.index + match[0].length - 1
    const text = argumentText(source, open)
    if (text === null) {
      found.push({ file: rel, call: match[0], why: 'unbalanced parentheses — could not be read' })
      continue
    }
    const call = `console.…(${text.replace(/\s+/g, ' ').slice(0, 90)})`
    for (const arg of splitArguments(text)) {
      if (!isLiteral(arg)) {
        found.push({ file: rel, call, why: `argument is not a literal: ${arg.slice(0, 40)}` })
      }
    }
    if (ERROR_IDENTIFIER.test(text)) {
      found.push({ file: rel, call, why: 'argument list names a caught exception' })
    }
  }
  return found
}

describe('architectural sweep: the browser console carries no payload', () => {
  it('no browser-bound source logs anything but a literal', () => {
    const files = SCANNED.flatMap((d) => sourceFilesUnder(join(ROOT, d)))
    // Guards the sweep itself: a walk that finds nothing would pass in silence.
    expect(files.length, 'the sweep walked no files — it is not looking').toBeGreaterThan(200)

    let callSites = 0
    const found: Offence[] = []
    for (const file of files) {
      const rel = relative(ROOT, file)
      if (rel === SANCTIONED) continue
      const source = code(readFileSync(file, 'utf8'))
      const matches = source.match(/console\s*\.\s*(?:error|warn|info|log|debug|trace)\s*\(/g)
      callSites += matches?.length ?? 0
      found.push(...offences(rel, source))
    }

    // Second guard: pattern matching nothing looks identical to a clean tree.
    expect(callSites, 'the sweep matched no console call at all — the pattern broke').toBeGreaterThan(0)

    expect(
      found,
      'A browser console on a shared workstation outlives the session and the user. Log a ' +
        'literal, or route the failure through `logFailure`/`warnFailure` in ' +
        `\`${SANCTIONED}\` — they emit scope plus a bucketed exception name in production and ` +
        'the full object in development (the health-data rules, GitHub #71).',
    ).toEqual([])
  })

  it('the sanctioned module is the only exemption, and it is small enough to read', () => {
    const lines = readFileSync(join(ROOT, SANCTIONED), 'utf8').split('\n').length
    expect(lines).toBeLessThan(80)
  })
})
