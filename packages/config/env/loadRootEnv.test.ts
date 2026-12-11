import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findMonorepoRoot, loadRootEnv, parseEnvLine } from './loadRootEnv.js'

describe('parseEnvLine', () => {
  it('parses KEY=VALUE and ignores comments/blank', () => {
    expect(parseEnvLine('FOO=bar')).toEqual({ key: 'FOO', value: 'bar' })
    expect(parseEnvLine('FOO="bar baz"')).toEqual({ key: 'FOO', value: 'bar baz' })
    expect(parseEnvLine("FOO='x'")).toEqual({ key: 'FOO', value: 'x' })
    expect(parseEnvLine('# comment')).toBeNull()
    expect(parseEnvLine('')).toBeNull()
    expect(parseEnvLine('=novalue')).toBeNull()
  })
})

describe('findMonorepoRoot + loadRootEnv', () => {
  const leftovers: string[] = []

  afterEach(() => {
    for (const dir of leftovers.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
    delete process.env.__KENELAFIA_NODE_ENV_TEST__
  })

  it('finds workspace root by walking up', () => {
    const root = mkdtempSync(join(tmpdir(), 'kenelafia-env-'))
    leftovers.push(root)
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n')
    const nested = join(root, 'packages', 'config', 'env')
    mkdirSync(nested, { recursive: true })
    expect(findMonorepoRoot(nested)).toBe(root)
  })

  it('returns null outside a workspace', () => {
    const orphan = mkdtempSync(join(tmpdir(), 'kenelafia-orphan-'))
    leftovers.push(orphan)
    expect(findMonorepoRoot(orphan)).toBeNull()
  })

  it('loads .env without overriding existing process.env', () => {
    const root = mkdtempSync(join(tmpdir(), 'kenelafia-env-load-'))
    leftovers.push(root)
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n')
    writeFileSync(
      join(root, '.env'),
      ['__KENELAFIA_NODE_ENV_TEST__=from-file', 'PATH=should-not-win', ''].join('\n'),
    )
    const nested = join(root, 'a', 'b')
    mkdirSync(nested, { recursive: true })

    process.env.__KENELAFIA_NODE_ENV_TEST__ = 'already-set'
    const pathBefore = process.env.PATH

    loadRootEnv(join(nested, 'fake-module.js'))

    expect(process.env.__KENELAFIA_NODE_ENV_TEST__).toBe('already-set')
    expect(process.env.PATH).toBe(pathBefore)

    delete process.env.__KENELAFIA_NODE_ENV_TEST__
    loadRootEnv(join(nested, 'fake-module.js'))
    expect(process.env.__KENELAFIA_NODE_ENV_TEST__).toBe('from-file')
  })
})
