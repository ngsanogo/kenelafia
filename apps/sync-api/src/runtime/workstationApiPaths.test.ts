/**
 * Every API path the workstation code names is a route this server serves.
 *
 * The two apps share their request and response types through `@kenelafia/api-contract`, but a path
 * is a string: renaming or removing a route left the workstation calling a 404 while both suites
 * stayed green, each against its own side. Paths are read from the workstation's source, the way
 * it builds them (`'/api/v1/…'` and template literals), and matched against the route table.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { openTestPool } from '../sync/testHelpers.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

/** Turns the source text of a path into a pattern: parameters as `:p`, queries dropped. */
function normalise(raw: string): string {
  return raw
    .replace(/\/\$\{[^}]*\}/g, '/:p') // a parameter segment
    .replace(/\$\{[^}]*\}$/, '*') // something glued at the end: a query, or further segments
    .replace(/\?.*$/, '')
}

/**
 * `/api/v1/…` paths in the workstation's production source, written literally or after the API base
 * (`${syncApiBase()}/api/v1/…`). The account client prefixes its routes in one helper, `send()`, so
 * its paths are read from that helper's calls.
 */
function workstationPaths(): string[] {
  const files = execFileSync('git', ['ls-files', 'apps/web/src/**/*.ts', 'apps/web/src/**/*.tsx'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file && !/\.test\.tsx?$/.test(file))
  const paths = new Set<string>()
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8')
    for (const [, raw] of text.matchAll(/['"`}](\/api\/v1\/[^'"`\s]*)/g)) {
      if (!raw.includes('...')) paths.add(normalise(raw))
    }
  }
  const account = readFileSync(join(ROOT, 'apps/web/src/ecosystem/ecosystemClient.ts'), 'utf8')
  for (const [, raw] of account.matchAll(/\bsend(?:<\w+>)?\(\s*['"`](\/[^'"`]*)['"`]/g)) {
    paths.add(normalise(`/api/v1/ecosystem${raw}`))
  }
  return [...paths].sort()
}

/** Same segments, each equal or a parameter on either side; a trailing `*` accepts any rest. */
function served(path: string, route: string): boolean {
  const open = path.endsWith('*')
  const a = (open ? path.slice(0, -1) : path).split('/')
  const b = route.split('/')
  const lengthFits = open ? b.length >= a.length : a.length === b.length
  return (
    lengthFits &&
    a.every(
      (seg, i) =>
        seg === b[i] ||
        seg.startsWith(':') ||
        b[i]?.startsWith(':') ||
        (open && i === a.length - 1 && b[i]?.startsWith(seg)),
    )
  )
}

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

describe('the API paths the workstation calls', () => {
  it('are all served by this server', () => {
    const routes = createApp(pool).routes.map((r) => r.path)
    const paths = workstationPaths()

    expect(
      paths.length,
      'the sweep found almost no path: it is not reading the workstation',
    ).toBeGreaterThan(50)
    expect(paths.filter((path) => !routes.some((route) => served(path, route)))).toEqual([])
  })
})
