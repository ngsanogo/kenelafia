/**
 * The re-apply command as the operator runs it after a restore: its exit code is the whole verdict
 * a restore procedure reads, so it is checked on the process, not only on the function
 * that computes it.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Runs the command over a ledger holding `lines`. */
function reapply(lines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'erasure-ledger-cli-'))
  dirs.push(dir)
  const ledger = join(dir, 'ledger.jsonl')
  writeFileSync(ledger, lines.map((line) => `${line}\n`).join(''))
  return spawnSync(process.execPath, ['--import', 'tsx', join(here, 'erasureLedgerReapplyCli.ts')], {
    cwd: join(here, '../..'),
    env: { ...process.env, ERASURE_LEDGER_PATH: ledger },
    encoding: 'utf8',
  })
}

describe('erasure-ledger:reapply, as a process', () => {
  it('exits 0 when nothing in the ledger was left undone', () => {
    const run = reapply([])

    expect(run.status, run.stderr).toBe(0)
  })

  it('exits 1 when a line of the ledger cannot be read', () => {
    const run = reapply(['{"v":1,"siteId":"site-a","subjectId":'])

    expect(run.status).toBe(1)
    expect(run.stdout).toContain('"malformedLines":1')
  })
})
