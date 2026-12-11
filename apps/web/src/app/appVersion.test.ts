import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveBundleVersion } from './resolveBundleVersion'
import { APP_VERSION } from './appVersion'

/**
 * Guards the build-time injection, not the constant: `APP_VERSION` falls back to `'unknown'` when
 * `define` is not wired, so asserting the fallback is absent turns a silent misconfiguration into a
 * red test.
 */
describe('APP_VERSION', () => {
  it('is injected at build time, not left at the unknown marker', () => {
    expect(APP_VERSION).not.toBe('unknown')
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/)
  })

  /**
   * A shape check cannot catch a wrong-but-well-formed value — only a comparison against the
   * resolver (stamp → git tag → root package.json) can.
   *
   * Unstamped under Vitest, the injected value must equal `resolveBundleVersion` for this tree.
   * Sabotage: point `vite.config.ts` back at `apps/web/package.json` and this goes red.
   */
  it('matches resolveBundleVersion for this checkout', () => {
    const rootVersion = (
      JSON.parse(readFileSync(path.join(import.meta.dirname, '../../../../package.json'), 'utf8')) as {
        version: string
      }
    ).version
    let gitTag: string | null = null
    try {
      gitTag = execFileSync('git', ['describe', '--tags', '--match', 'v*', '--abbrev=0'], {
        cwd: path.join(import.meta.dirname, '../../../..'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      gitTag = null
    }
    const expected = resolveBundleVersion({
      stamped: process.env['APP_VERSION'],
      gitTag,
      packageVersion: rootVersion,
    })
    expect(APP_VERSION).toBe(expected)
  })
})
