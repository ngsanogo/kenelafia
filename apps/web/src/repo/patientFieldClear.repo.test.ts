import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import type { WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { openChangeLogPatch } from './auditSeal'

/**
 * Clearing an optional field on a sealed patient record (guards the `stripProtected` no-op
 * in `core/clearableField.ts`). Pins two things: the field is actually gone at rest, not just
 * from the returned object; and the clear replicates as a change-log entry naming the field,
 * so a peer learns the field was erased instead of re-surfacing it on the next merge.
 *
 * Repositories are built with a DEK, or sealing is off and the test proves nothing.
 */

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}

const basePatient = {
  family: 'Diallo',
  given: ['Awa'],
  gender: 'female' as const,
  birthDate: '1990-01-01',
  birthDatePrecision: 'day' as const,
  birthDateEstimated: false,
}

beforeEach(async () => {
  dbName = `test-field-clear-${counter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

async function changesFor(
  id: string,
): Promise<{ changedFields: string[]; patch: Record<string, unknown> }[]> {
  const rows = await db.changeLog.where('entityId').equals(id).toArray()
  const out = []
  for (const r of rows) {
    out.push({ changedFields: r.changedFields, patch: await openChangeLogPatch(kp.getDek(), r) })
  }
  return out
}

describe('clearing an optional field (empty string patch)', () => {
  it('removes a text field, and it stays gone on re-read', async () => {
    const p = await repos.patients.create({ ...basePatient, phone: '00761122', email: 'a@b.c' }, ctx)

    await repos.patients.update(p.id, { phone: '' }, ctx)

    const read = await repos.patients.get(p.id)
    expect(read?.phone).toBeFalsy()
    // The other field is untouched — a clear is one field, not a reset of the record.
    expect(read?.email).toBe('a@b.c')
    // Derived index field follows the cleared source, so search cannot still match the old number.
    expect(read?.phoneDigits).toBeUndefined()
  })

  it('records the clear as a replicable change naming the field', async () => {
    const p = await repos.patients.create({ ...basePatient, phone: '00761122' }, ctx)
    await repos.patients.update(p.id, { phone: '' }, ctx)

    const updates = (await changesFor(p.id)).filter((c) => c.changedFields.includes('phone'))
    // Two writes touched phone: the create and the clear.
    expect(updates.length).toBe(2)
    const clear = updates.at(-1)!
    expect(clear.patch.phone).toBe('')
  })

  it('undefined does NOT clear (the silent no-op the fix exists to avoid)', async () => {
    const p = await repos.patients.create({ ...basePatient, phone: '00761122' }, ctx)

    // `stripProtected` drops undefined, so this is a no-op — the guarantee the form relies on when it
    // chooses '' over undefined for a genuine clear.
    await repos.patients.update(p.id, { phone: undefined }, ctx)

    expect((await repos.patients.get(p.id))?.phone).toBe('00761122')
  })

  it('clears a closed-choice field via its sentinel', async () => {
    const p = await repos.patients.create({ ...basePatient, maritalStatus: 'married' }, ctx)

    await repos.patients.update(p.id, { maritalStatus: 'unknown' }, ctx)

    expect((await repos.patients.get(p.id))?.maritalStatus).toBe('unknown')
    const updates = (await changesFor(p.id)).filter((c) => c.changedFields.includes('maritalStatus'))
    expect(updates.at(-1)!.patch.maritalStatus).toBe('unknown')
  })

  it('resets an insured patient to self-pay (structured coverage), erasing the insurer', async () => {
    const p = await repos.patients.create(
      { ...basePatient, coverage: { type: 'amo', memberId: 'AMO-1' } },
      ctx,
    )

    // What the form sends via `coverageForSave` when reset to self-pay.
    await repos.patients.update(p.id, { coverage: { type: 'self-pay' } }, ctx)

    const read = await repos.patients.get(p.id)
    expect(read?.coverage).toEqual({ type: 'self-pay' })
    // The insurer number is gone from the record, at rest, not merely from the returned object.
    const row = await db.patients.get(p.id)
    expect(JSON.stringify(row)).not.toContain('AMO-1')
  })
})
