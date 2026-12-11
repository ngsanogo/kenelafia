import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON } from '@kenelafia/domain/identity'
import {
  advancePullCursor,
  advancePullCursorFromEntities,
  clearPullCursors,
  readPullCursor,
} from './pullCursor'

/** A fixed "now" (~2025) so the future-bound in isAdoptableWireHlc is deterministic under test. */
const NOW = 1_750_000_000_000

let db: KenelafiaDB
let counter = 0
let dbName: string

beforeEach(() => {
  dbName = `test-pull-cursor-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('pullCursor', () => {
  it('returns undefined when no cursor is stored', async () => {
    expect(await readPullCursor(db, 'Patient')).toBeUndefined()
  })

  it('advances the cursor to the most recent HLC', async () => {
    await advancePullCursor(db, 'Patient', '000000000000010:00001:dev-a')
    await advancePullCursor(db, 'Patient', '000000000000020:00001:dev-b')
    expect(await readPullCursor(db, 'Patient')).toBe('000000000000020:00001:dev-b')
  })

  it('does not move the cursor backwards when the incoming HLC is older', async () => {
    await advancePullCursor(db, 'Patient', '000000000000020:00001:dev-b')
    await advancePullCursor(db, 'Patient', '000000000000010:00001:dev-a')
    expect(await readPullCursor(db, 'Patient')).toBe('000000000000020:00001:dev-b')
  })

  it('computes the max HLC over a batch of entities', async () => {
    await advancePullCursorFromEntities(
      db,
      'Pregnancy',
      [
        { updatedAtHlc: '000000000000010:00001:dev-a' },
        { updatedAtHlc: '000000000000030:00001:dev-c' },
        { updatedAtHlc: '000000000000020:00001:dev-b' },
      ],
      NOW,
    )
    expect(await readPullCursor(db, 'Pregnancy')).toBe('000000000000030:00001:dev-c')
  })

  it('ignores a non-adoptable HLC (malformed or implausibly future) so the cursor cannot freeze (#335)', async () => {
    await advancePullCursorFromEntities(
      db,
      'Pregnancy',
      [
        { updatedAtHlc: '001750000000000:00001:dev-a' },
        { updatedAtHlc: '999999999999999:99999:dev-x' }, // future-bound stamp
        { updatedAtHlc: '9:0:dev-y' }, // malformed — sorts above every 15-digit stamp
      ],
      NOW,
    )
    // Adopt only adoptable stamps; a poison max would freeze every later pull of this type.
    expect(await readPullCursor(db, 'Pregnancy')).toBe('001750000000000:00001:dev-a')
  })

  it('clears every cursor', async () => {
    await advancePullCursor(db, 'Patient', '000000000000010:00001:dev-a')
    await clearPullCursors(db)
    expect(await db.singletons.get(SINGLETON.syncPull)).toBeUndefined()
  })
})
