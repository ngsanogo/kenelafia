import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * ARCHITECTURAL SWEEP — production build must not require Playwright sources.
 * `pnpm build` type-checks `tsconfig.build.json` only; `pnpm typecheck` keeps the full graph including e2e.
 * (Docker excludes e2e; root `tsc -b` would otherwise fail with TS18003.)
 */

const WEB_ROOT = new URL('../../..', import.meta.url).pathname

function referencePaths(tsconfigPath: string): string[] {
  const text = readFileSync(tsconfigPath, 'utf8')
  return [...text.matchAll(/"path"\s*:\s*"([^"]+)"/g)].map((m) => m[1]).sort()
}

describe('production build tsconfig excludes e2e', () => {
  it('build script invokes tsc -b on tsconfig.build.json', () => {
    const pkg = JSON.parse(readFileSync(join(WEB_ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    expect(pkg.scripts.build).toContain('tsc -b tsconfig.build.json')
    expect(pkg.scripts.typecheck).toMatch(/tsc -b/)
    expect(pkg.scripts.build).not.toEqual(pkg.scripts.typecheck)
  })

  it('tsconfig.build.json references only app and node projects', () => {
    const paths = referencePaths(join(WEB_ROOT, 'tsconfig.build.json'))
    expect(paths).toEqual(['./tsconfig.app.json', './tsconfig.node.json'])
    expect(paths.some((p) => p.includes('e2e'))).toBe(false)
  })

  it('root tsconfig.json still type-checks e2e via project references', () => {
    const paths = referencePaths(join(WEB_ROOT, 'tsconfig.json'))
    expect(paths).toContain('./tsconfig.e2e.json')
  })
})
