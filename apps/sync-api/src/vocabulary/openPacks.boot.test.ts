/**
 * Boot skips packs already in the ledger; `pnpm vocabulary:load` uses `mode: 'all'` to reload.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { createPool, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { loadOpenVocabularyPacks } from './openPacks.js'

describe('open vocabulary packs at boot', () => {
  let pool: pg.Pool
  let dir: string

  beforeAll(async () => {
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    dir = mkdtempSync(join(tmpdir(), 'kenelafia-cvx-'))
    writeFileSync(
      join(dir, 'CVX.txt'),
      '00        |Sample A|sample vaccine, made-up active entry||Active|False|2010/05/28\n',
    )
    await pool.query("DELETE FROM vocabulary_pack WHERE pack_id = 'cvx-cdc'")
  })

  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true })
    await pool?.end()
  })

  it('loads a pack the ledger does not hold, then leaves it on the next boot, and reloads on request', async () => {
    const client = await pool.connect()
    try {
      const first = await loadOpenVocabularyPacks(client, dir)
      expect(first.cvx).toBe(1)

      const restart = await loadOpenVocabularyPacks(client, dir)
      expect(restart.cvx).toBe(0)
      expect(restart.skipped).toContain('cvx:loaded')

      const explicit = await loadOpenVocabularyPacks(client, dir, 'all')
      expect(explicit.cvx).toBe(1)
    } finally {
      client.release()
    }
  })
})
