import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import { toWireChange } from './enroll'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { awaitPendingChangeLogSeals } from '@/repo/auditSeal'
import type { WriteContext } from '@/repo/repository'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'

/**
 * `toWireChange` must strip `passwordHash` from User patches and `changedFields` before sync.
 */
function userEntry(patch: Record<string, unknown>, changedFields: string[]): ChangeLogEntry {
  return {
    changeId: '11111111-1111-4111-8111-111111111111',
    entityType: 'User',
    entityId: '22222222-2222-4222-8222-222222222222',
    category: 'system',
    op: 'update',
    version: 2,
    baseVersion: 1,
    hlc: '001784351004612:00000:dev',
    deviceId: 'dev',
    siteId: 'site',
    authorId: 'author',
    wallClock: '2026-07-18T00:00:00.000Z',
    changedFields,
    // Cleartext patch → openChangeLogPatch returns it directly (no DEK needed for the test).
    patch,
    syncState: 'pending',
    attemptCount: 0,
  }
}

describe('toWireChange — credentials never cross the wire', () => {
  it('strips passwordHash from a User patch AND from changedFields', async () => {
    const entry = userEntry({ name: 'Dr Awa', role: 'Physician', passwordHash: 'SECRET-HASH' }, [
      'name',
      'role',
      'passwordHash',
    ])

    const wire = await toWireChange(entry)

    expect(wire.patch).toEqual({ name: 'Dr Awa', role: 'Physician' })
    expect('passwordHash' in wire.patch).toBe(false)
    // The field NAMES must not leak either — the server rejects a User change that merely names one.
    expect(wire.changedFields).toEqual(['name', 'role'])
  })

  it('also strips credentials nested in fieldMeta', async () => {
    const entry = userEntry(
      {
        name: 'Dr Awa',
        passwordHash: 'SECRET',
        fieldMeta: {
          name: { hlc: 'h', deviceId: 'd' },
          passwordHash: { hlc: 'h', deviceId: 'd' },
        },
      },
      ['name', 'passwordHash'],
    )

    const wire = await toWireChange(entry)

    expect(wire.patch).not.toHaveProperty('passwordHash')
    expect(wire.patch.fieldMeta).toEqual({ name: { hlc: 'h', deviceId: 'd' } })
  })

  it('leaves non-User entities untouched', async () => {
    const entry: ChangeLogEntry = { ...userEntry({ value: 42 }, ['value']), entityType: 'Observation' }

    const wire = await toWireChange(entry)

    expect(wire.patch).toEqual({ value: 42 })
    expect(wire.changedFields).toEqual(['value'])
  })
})

/**
 * Sealed repository writes → outbox → wire: full domain patch beside `enc` for server merge; disk
 * on the receiver stays sealed via `enc`.
 */
describe('what a REAL sealed write puts on the wire', () => {
  let db: KenelafiaDB
  let repos: Repositories
  let kp: SessionKeyProvider
  let dbName: string
  let n = 0
  const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }

  beforeEach(async () => {
    dbName = `test-wire-real-${n++}`
    db = openDb(dbName)
    kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    repos = makeRepositories(db, kp)
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete(dbName)
  })

  const draft = () => ({
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female' as const,
    birthDate: '1994-05-02',
    birthDatePrecision: 'day' as const,
    birthDateEstimated: false,
  })

  /** Wire carries cleartext domain fields for server merge; `enc` seals what lands on disk locally. */
  it('an UPDATE carries the full patch beside enc', async () => {
    const p = await repos.patients.create(draft(), ctx)
    await repos.patients.update(p.id, { family: 'Konaté' }, ctx)
    await awaitPendingChangeLogSeals(db)

    const rows = await db.changeLog.orderBy('seq').toArray()
    const updateRow = rows.find((r) => r.op === 'update' && r.entityId === p.id)
    expect(updateRow, 'no journal entry for update').toBeDefined()

    const wire = await toWireChange(updateRow!, kp.getDek())
    const json = JSON.stringify(wire.patch)

    expect(wire.patch.enc, 'sealed envelope missing from patch').toBeDefined()
    // The server must be able to merge and police the change it stores.
    expect(json).toContain('Konaté')
  })

  it('a CREATE carries the full record beside enc', async () => {
    const p = await repos.patients.create(draft(), ctx)
    await awaitPendingChangeLogSeals(db)

    const rows = await db.changeLog.orderBy('seq').toArray()
    const createRow = rows.find((r) => r.op === 'create' && r.entityId === p.id)
    expect(createRow, 'aucune entrée de journal pour la création').toBeDefined()

    // Assert journal seal finished before inferring wire shape from the row.
    expect(
      createRow!.encPatch,
      'scellement du journal non terminé : ce test ne peut rien prouver sur ce qui circule (course, pas fuite)',
    ).toBeDefined()
    expect(createRow!.patch, 'patch encore en clair au repos : même course').toBeUndefined()

    const wire = await toWireChange(createRow!, kp.getDek())
    const json = JSON.stringify(wire.patch)

    expect(json).toContain('Traoré')
    expect(wire.patch.enc).toBeDefined()
  })

  it('the journal row itself holds no cleartext patch once the seal has settled', async () => {
    const p = await repos.patients.create(draft(), ctx)
    await repos.patients.update(p.id, { family: 'Konaté' }, ctx)
    await awaitPendingChangeLogSeals(db)

    const rows = await db.changeLog.toArray()
    expect(rows.length).toBeGreaterThan(1)
    for (const r of rows) {
      expect(r.patch, `seq=${r.seq} still has a cleartext patch at rest`).toBeUndefined()
      expect(r.encPatch, `seq=${r.seq} missing sealed envelope`).toBeDefined()
    }
  })
})

/**
 * Until its background seal lands, a creation's journal row holds only what may lie on the disk:
 * clear keys, metadata and the record's envelope. A push can run at that very moment.
 */
describe('toWireChange — a creation whose journal is not sealed yet', () => {
  let db: KenelafiaDB
  const keyProvider = new SessionKeyProvider()
  const ctx: WriteContext = { siteId: 's1', deviceId: 'dev', userId: 'u1', role: 'Physician' }

  beforeEach(async () => {
    db = openDb(`wire-unsealed-${Date.now()}`)
    keyProvider.setDek(await importDek(generateDek()))
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    db.close()
    await Dexie.delete(db.name)
  })

  async function creationNotSealedYet(): Promise<ChangeLogEntry> {
    // The background write never lands, as if it were still running.
    vi.spyOn(db.changeLog, 'update').mockImplementation(
      () => new Promise(() => {}) as ReturnType<typeof db.changeLog.update>,
    )
    await makeRepositories(db, keyProvider).patients.create(
      {
        family: 'Diallo',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        phone: '00700000',
      },
      ctx,
    )
    const entry = (await db.changeLog.toArray())[0]
    expect(entry.patch, 'witness: only the disk-safe shape is there').not.toHaveProperty('family')
    expect(entry.encPatch).toBeUndefined()
    return entry
  }

  it('still sends every field, not only the envelope', async () => {
    const entry = await creationNotSealedYet()
    const wire = await toWireChange(entry, keyProvider.getDek())

    expect(wire.patch).toMatchObject({ family: 'Diallo', given: ['Awa'], phone: '00700000' })
    expect(wire.patch.readableId).toBe(entry.patch?.readableId)
    expect(wire.changedFields).toEqual(expect.arrayContaining(['family', 'given', 'phone']))
  })

  it('waits for the facility key rather than sending an incomplete record', async () => {
    const entry = await creationNotSealedYet()
    await expect(toWireChange(entry)).rejects.toThrow(SealedRecordLockedError)
  })
})
