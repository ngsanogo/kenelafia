import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

/** Spawn a fresh process — importing the entry here would load this checkout's `.env`. */
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function probeAfterImport(startingValue?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'kenelafia-env-entry-'))
  roots.push(root)
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n')
  writeFileSync(join(root, '.env'), 'KENELAFIA_LOAD_PROBE=from-root-env\n')
  const env = join(root, 'packages', 'config', 'env')
  mkdirSync(env, { recursive: true })
  for (const file of ['load.js', 'loadRootEnv.js']) {
    copyFileSync(join(import.meta.dirname, file), join(env, file))
  }
  const { KENELAFIA_LOAD_PROBE: _, ...inherited } = process.env
  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(pathToFileURL(join(env, 'load.js')).href)});` +
        `process.stdout.write(process.env.KENELAFIA_LOAD_PROBE ?? 'unset')`,
    ],
    {
      encoding: 'utf8',
      env:
        startingValue === undefined ? inherited : { ...inherited, KENELAFIA_LOAD_PROBE: startingValue },
    },
  )
  expect(run.status, run.stderr).toBe(0)
  return run.stdout
}

describe('env/load side-effect entry', () => {
  it('puts the root .env into the environment on import', () => {
    expect(probeAfterImport()).toBe('from-root-env')
  })

  it('leaves a variable that was already set alone', () => {
    expect(probeAfterImport('from-the-caller')).toBe('from-the-caller')
  })
})
