import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { Repository, type WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import {
  DurabilityAssertionError,
  EntityNotFoundError,
  SealedRecordLockedError,
  StaleWriteError,
} from '@kenelafia/domain/errors'
import type { DebugRecord } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { generateDek, importDek, openRecord, sealRecord } from '@/core/keyvault'
import { openChangeLogPatch } from './auditSeal'
import { mergePatients } from './patients'
import { buildPatientIndex } from './patientIndex'
import { nowIso } from '@/core/clock'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seedSite(prefix = 'CSK') {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: prefix,
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  dbName = `test-repo-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  // Fail-closed sealing is the product path — suites that need cleartext pass
  // `{ allowCleartextWrites: true }` explicitly.
  repos = makeRepositories(db, kp)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('Repository — atomic write: state + change log + HLC', () => {
  it('create writes the entity AND its change-log entry in the same transaction', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: 'p' }, ctx)
    expect(e.version).toBe(1)
    expect(e.del).toBe(0)
    expect(e.deletedAt).toBeNull()
    expect(e.createdBy).toBe('user-1')
    expect(e.originDeviceId).toBe('device-1')

    const stored = await db.debugRecords.get(e.id)
    expect(stored).toBeDefined()

    const log = await db.changeLog.toArray()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ op: 'create', entityId: e.id, version: 1, baseVersion: null })
    expect(log[0].changedFields).toEqual(expect.arrayContaining(['label', 'payload']))
  })

  it('advances and persists the HLC on every write', async () => {
    const a = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    const b = await repos.debugRecords.create({ label: 'b', payload: '2' }, ctx)
    expect(b.updatedAtHlc > a.updatedAtHlc).toBe(true)
    const hlc = await db.singletons.get(SINGLETON.hlc)
    expect(hlc).toBeDefined()
  })

  it('update bumps the version and logs baseVersion plus the changed fields', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    const u = await repos.debugRecords.update(e.id, { payload: '2' }, ctx)
    expect(u.version).toBe(2)
    expect(u.payload).toBe('2')
    expect(u.fieldMeta?.payload?.hlc).toBe(u.updatedAtHlc)

    const log = await db.changeLog.orderBy('seq').toArray()
    expect(log).toHaveLength(2)
    expect(log[1]).toMatchObject({ op: 'update', version: 2, baseVersion: 1 })
    expect(log[1].changedFields).toEqual(['payload'])
  })

  it('an update with no actual change logs nothing', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    const u = await repos.debugRecords.update(e.id, {}, ctx)
    expect(u.version).toBe(1)
    expect(await db.changeLog.count()).toBe(1)
  })

  it('rejects a stale optimistic write (StaleWriteError)', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    await repos.debugRecords.update(e.id, { payload: '2' }, ctx)
    await expect(
      repos.debugRecords.update(e.id, { payload: '3' }, ctx, { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(StaleWriteError)
  })

  it('update/delete on an unknown id throws EntityNotFoundError', async () => {
    await expect(repos.debugRecords.update('nope', { payload: 'x' }, ctx)).rejects.toBeInstanceOf(
      EntityNotFoundError,
    )
    await expect(repos.debugRecords.softDelete('nope', 'r', ctx)).rejects.toBeInstanceOf(
      EntityNotFoundError,
    )
  })

  it('softDelete sets the tombstone, hides the row from get(), keeps it visible via getIncludingDeleted, and is idempotent', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    const d = await repos.debugRecords.softDelete(e.id, 'doublon', ctx)
    expect(d.del).toBe(1)
    expect(d.deletedAt).not.toBeNull()
    expect(d.deleteReason).toBe('doublon')

    expect(await repos.debugRecords.get(e.id)).toBeUndefined()
    expect(await repos.debugRecords.getIncludingDeleted(e.id)).toBeDefined()

    const again = await repos.debugRecords.softDelete(e.id, 'encore', ctx)
    expect(again.version).toBe(d.version)
    expect(await db.changeLog.count()).toBe(2)
  })

  it('undelete clears the tombstone, restores get()/listActive, and logs an op:update change', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    const d = await repos.debugRecords.softDelete(e.id, 'doublon', ctx)
    expect(await repos.debugRecords.listDeleted()).toHaveLength(1)

    const u = await repos.debugRecords.undelete(e.id, ctx)
    expect(u.del).toBe(0)
    expect(u.deletedAt).toBeNull()
    expect(u.deleteReason).toBeNull()
    expect(u.version).toBe(d.version + 1)
    expect(u.fieldMeta?.deletedAt?.hlc).toBe(u.updatedAtHlc) // fresh HLC → LWW resurrection

    expect(await repos.debugRecords.get(e.id)).toBeDefined()
    expect(await repos.debugRecords.listDeleted()).toHaveLength(0)

    // Field-aware update (not a bespoke op) so a concurrent delete resolves by HLC.
    const log = await db.changeLog.orderBy('seq').toArray()
    expect(log).toHaveLength(3)
    expect(log[2]).toMatchObject({ op: 'update', version: d.version + 1, baseVersion: d.version })

    const again = await repos.debugRecords.undelete(e.id, ctx)
    expect(again.version).toBe(u.version)
    expect(await db.changeLog.count()).toBe(3)
  })

  it('undelete on an unknown id throws EntityNotFoundError', async () => {
    await expect(repos.debugRecords.undelete('nope', ctx)).rejects.toBeInstanceOf(EntityNotFoundError)
  })
})

describe('Repository — Patient: derived fields + readableId (single source at write time)', () => {
  it('computes the derived fields and allocates a readableId in the expected format', async () => {
    await seedSite('CSK')
    const p = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1994-05-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        phone: '+223 00 76 11 22',
      },
      ctx,
    )
    expect(p.familyNormalized).toBe('traore')
    expect(p.givenNormalized).toBe('awa')
    expect(p.familyPhonetic).toBeTruthy()
    expect(p.phoneDigits).toBe('00761122') // canonical national number (+223 dialling code stripped)
    expect(p.birthYear).toBe(1994)
    expect(p.readableId).toMatch(/^CSK-\d{2}[0-9A-Z]{4,}[0-9A-Z]$/)
  })

  it('increments the readableId sequence from one patient to the next', async () => {
    await seedSite('CSK')
    const base = {
      given: ['X'],
      gender: 'female' as const,
      birthDate: '1990-01-01',
      birthDatePrecision: 'year' as const,
      birthDateEstimated: true,
    }
    const p1 = await repos.patients.create({ ...base, family: 'A' }, ctx)
    const p2 = await repos.patients.create({ ...base, family: 'B' }, ctx)
    expect(p1.readableId).not.toBe(p2.readableId)
  })

  it('recomputes the phonetic key when the family name changes on update', async () => {
    await seedSite('CSK')
    const p = await repos.patients.create(
      {
        family: 'Traore',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1994-05-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const u = await repos.patients.update(p.id, { family: 'Diallo' }, ctx)
    expect(u.familyNormalized).toBe('diallo')
    expect(u.familyPhonetic).not.toBe(p.familyPhonetic)
  })

  it('clears the derived phoneDigits when the phone is emptied (no SSOT drift)', async () => {
    await seedSite('CSK')
    const p = await repos.patients.create(
      {
        family: 'Traore',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1994-05-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        phone: '+223 00 70 00 00',
      },
      ctx,
    )
    expect(p.phoneDigits).toBe('00700000')
    const u = await repos.patients.update(p.id, { phone: '' }, ctx)
    expect(u.phoneDigits).toBeUndefined()
  })

  it('refuses a hand-written managed field (readableId, derived fields) on update', async () => {
    await seedSite('CSK')
    const p = await repos.patients.create(
      {
        family: 'Traore',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1994-05-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    // Deliberate type bypass: managed fields must be stripped at runtime.
    const forged = { readableId: 'FORGED-000', familyNormalized: 'zzz' } as unknown as Parameters<
      typeof repos.patients.update
    >[1]
    const u = await repos.patients.update(p.id, forged, ctx)
    expect(u.readableId).toBe(p.readableId)
    expect(u.familyNormalized).toBe('traore')
    expect(u.version).toBe(1)
  })
})

describe('Repository — resilience to power cuts (injected fault)', () => {
  it('a fault at the end of the transaction ROLLS BACK everything: no entity, no log entry, no HLC', async () => {
    const faultRepo = new Repository<DebugRecord>(db, 'DebugRecord', {
      faultHook: (phase) => {
        if (phase === 'before-readback') throw new Error('COUPURE')
      },
    })
    await expect(faultRepo.create({ label: 'x', payload: 'y' }, ctx)).rejects.toThrow('COUPURE')
    expect(await db.debugRecords.count()).toBe(0)
    expect(await db.changeLog.count()).toBe(0)
    expect(await db.singletons.get(SINGLETON.hlc)).toBeUndefined()
  })

  it('redacts the sensitive fields from the log (patch, changedFields AND the fieldMeta mirror)', async () => {
    const redactRepo = new Repository<DebugRecord>(db, 'DebugRecord', { redactKeys: ['payload'] })
    const e = await redactRepo.create({ label: 'a', payload: 'secret' }, ctx)
    const log = await db.changeLog.toArray()
    const patch = log[0].patch!
    expect(log[0].changedFields).not.toContain('payload')
    expect(patch.payload).toBeUndefined()
    expect((patch.fieldMeta as Record<string, unknown>)?.payload).toBeUndefined()
    // Redaction touches only the log: the stored entity keeps the value.
    expect((await db.debugRecords.get(e.id))?.payload).toBe('secret')
  })

  it('the read-back detects an intra-transaction divergence and aborts (DurabilityAssertionError)', async () => {
    const corruptRepo = new Repository<DebugRecord>(db, 'DebugRecord', {
      beforeReadBack: async (d, id) => {
        await d.debugRecords.delete(id)
      },
    })
    await expect(corruptRepo.create({ label: 'x', payload: 'y' }, ctx)).rejects.toBeInstanceOf(
      DurabilityAssertionError,
    )
    expect(await db.debugRecords.count()).toBe(0)
    expect(await db.changeLog.count()).toBe(0)
    expect(await db.singletons.get(SINGLETON.hlc)).toBeUndefined()
  })
})

describe('Repository — hydration at rest (transparent decryption)', () => {
  /**
   * STORAGE shape after write sealing: PHI lives in `enc`; the row's plaintext carries a placeholder.
   * Proves reads restore the sealed value.
   */
  async function sealExistingRecord(
    id: string,
    dek: CryptoKey,
    sealedFields: Record<string, unknown>,
    clearOverride: Partial<DebugRecord> = {},
  ) {
    const raw = await db.debugRecords.get(id)
    const blob = await sealRecord(dek, 'DebugRecord', id, sealedFields)
    await db.debugRecords.put({ ...raw!, ...clearOverride, enc: blob })
  }

  it('decrypts a sealed row on read (get) and strips the enc envelope', async () => {
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'l', payload: 'placeholder' }, ctx)
    await sealExistingRecord(rec.id, dek, { payload: 'valeur-scellée', label: 'label-scellé' })

    const got = await encRepos.debugRecords.get(rec.id)
    expect(got?.payload).toBe('valeur-scellée') // sealed value is the authority over plaintext
    // `label` is a clearKey: an honest seal never contains one, so hydrate must not let a forged
    // envelope override the server-policed row value.
    expect(got?.label).toBe('l')
    expect((got as { enc?: unknown }).enc).toBeUndefined()
    expect(got?.id).toBe(rec.id)
    expect(got?.version).toBe(rec.version)
  })

  it('a clearKey smuggled inside the envelope NEVER overrides the policed row value (⛔ forgery refusal)', async () => {
    // The server polices privileged transitions on the cleartext patch only — it cannot open `enc`.
    // A DEK-holding insider could seal a forged clearKey into the envelope; hydrate must not let
    // `enc` win. DebugRecord's `label` stands in for those fields.
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'policed-value', payload: 'p' }, ctx)
    await sealExistingRecord(rec.id, dek, { payload: 'sealed', label: 'forged-value' })

    const got = await encRepos.debugRecords.get(rec.id)
    expect(got?.label).toBe('policed-value')
    expect(got?.payload).toBe('sealed')
    const list = await encRepos.debugRecords.listActive()
    expect(list.find((r) => r.id === rec.id)?.label).toBe('policed-value')
  })

  it('a smuggled clearKey is NOT laundered into the row by a later update (⛔ forgery refusal, update path)', async () => {
    // `updateSealed` re-opens the envelope to re-seal; if that open kept a forged clearKey,
    // `materializeStoredRecord` would copy it into cleartext on the next edit. Both open paths
    // drop clearKeys (`dropSealedClearKeys`).
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'policed-value', payload: 'p' }, ctx)
    await sealExistingRecord(rec.id, dek, { payload: 'sealed', label: 'forged-value' })

    await encRepos.debugRecords.update(rec.id, { payload: 'p2' }, ctx)

    const got = await encRepos.debugRecords.get(rec.id)
    expect(got?.payload).toBe('p2')
    expect(got?.label).toBe('policed-value')
    const raw = await db.debugRecords.get(rec.id)
    expect((raw as { label?: string }).label).toBe('policed-value')
  })

  it('the on-disk storage does stay encrypted (no sealed plaintext in the raw row)', async () => {
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'l', payload: 'placeholder' }, ctx)
    await sealExistingRecord(rec.id, dek, { payload: 'Traoré-secret' })

    const raw = await db.debugRecords.get(rec.id)
    expect(JSON.stringify(raw)).not.toContain('Traoré-secret')
    expect(raw?.enc).toBeDefined()
  })

  it('listActive and getIncludingDeleted decrypt as well', async () => {
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'l', payload: 'placeholder' }, ctx)
    await sealExistingRecord(rec.id, dek, { payload: 'secret-liste' })

    const list = await encRepos.debugRecords.listActive()
    expect(list.find((r) => r.id === rec.id)?.payload).toBe('secret-liste')

    const one = await encRepos.debugRecords.getIncludingDeleted(rec.id)
    expect(one?.payload).toBe('secret-liste')
  })

  it('NO-OP on a plaintext row (no enc): the entity passes through unchanged', async () => {
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'l', payload: 'en-clair' }, ctx)
    const got = await encRepos.debugRecords.get(rec.id)
    expect(got).toMatchObject({ id: rec.id, label: 'l', payload: 'en-clair', version: 1 })
    expect((got as { enc?: unknown }).enc).toBeUndefined()
  })

  it('reading a sealed row WITHOUT a DEK throws SealedRecordLockedError (never partial plaintext)', async () => {
    const dek = await importDek(generateDek())
    const kp = new SessionKeyProvider()
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)
    const rec = await encRepos.debugRecords.create({ label: 'l', payload: 'p' }, ctx)
    await sealExistingRecord(rec.id, dek, { payload: 'secret' })

    kp.clear()
    await expect(encRepos.debugRecords.get(rec.id)).rejects.toBeInstanceOf(SealedRecordLockedError)

    const noKeyRepos = makeRepositories(db)
    await expect(noKeyRepos.debugRecords.get(rec.id)).rejects.toBeInstanceOf(SealedRecordLockedError)
  })

  it('AAD: an envelope forged for another id cannot be opened (anti row-swapping)', async () => {
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    const encRepos = makeRepositories(db, kp)

    const rec = await encRepos.debugRecords.create({ label: 'l', payload: 'p' }, ctx)
    // Blob sealed for another id → AAD `DebugRecord:${rec.id}` will not match.
    const blob = await sealRecord(dek, 'DebugRecord', 'autre-id', { payload: 'volé' })
    const raw = await db.debugRecords.get(rec.id)
    await db.debugRecords.put({ ...raw!, enc: blob })

    await expect(encRepos.debugRecords.get(rec.id)).rejects.toBeTruthy()
  })
})

describe('Repository — encryption at rest: sealing on write (real)', () => {
  const patientDraft = {
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female' as const,
    birthDate: '1994-05-02',
    birthDatePrecision: 'day' as const,
    birthDateEstimated: false,
    phone: '+223 00 76 11 22',
  }

  async function sealedSetup() {
    const kp = new SessionKeyProvider()
    const dek = await importDek(generateDek())
    kp.setDek(dek)
    await seedSite('CSK')
    return { kp, dek, encRepos: makeRepositories(db, kp) }
  }

  it('create seals PHI + derived fields into enc, wipes the plaintext, and returns without the envelope', async () => {
    const { dek, encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)

    expect(p.family).toBe('Traoré')
    expect(p.readableId).toMatch(/^CSK-/)
    expect((p as { enc?: unknown }).enc).toBeUndefined()

    const row = await db.patients.get(p.id)
    expect(row?.enc).toBeDefined()
    expect(row?.family).toBeUndefined()
    expect(row?.readableId).toMatch(/^CSK-/)

    const opened = await openRecord<Record<string, unknown>>(dek, 'Patient', p.id, row!.enc!)
    expect(opened.family).toBe('Traoré')
    expect(opened.familyNormalized).toBe('traore')
    expect(opened.phoneDigits).toBe('00761122')
    expect(opened.readableId).toBeUndefined() // clearKey
    expect(opened.id).toBeUndefined()
    expect(opened.version).toBeUndefined()
  })

  it('the stored envelope contains no identifying plaintext', async () => {
    const { encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    const row = await db.patients.get(p.id)
    expect(JSON.stringify(row?.enc)).not.toContain('Traoré')
    expect(JSON.stringify(row?.enc)).not.toContain('00761122')
  })

  it('get() reads enc as the AUTHORITY (proof: with no residual plaintext, hydrate rebuilds the value)', async () => {
    const { encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    const got = await encRepos.patients.get(p.id)
    expect(got?.family).toBe('Traoré')
  })

  it('updating a PHI field re-seals the envelope and logs enc (coherent replay)', async () => {
    const { dek, encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    const u = await encRepos.patients.update(p.id, { family: 'Diallo' }, ctx)

    expect(u.family).toBe('Diallo')
    expect(u.familyNormalized).toBe('diallo')
    expect(u.version).toBe(2)
    expect((u as { enc?: unknown }).enc).toBeUndefined()

    const row = await db.patients.get(p.id)
    const opened = await openRecord<Record<string, unknown>>(dek, 'Patient', p.id, row!.enc!)
    expect(opened.family).toBe('Diallo')
    expect(opened.familyNormalized).toBe('diallo')

    const log = await db.changeLog.where('entityId').equals(p.id).toArray()
    const updateEntry = log.find((e) => e.op === 'update')!
    const updatePatch = await openChangeLogPatch(dek, updateEntry)
    expect(updatePatch.enc).toBeDefined()
  })

  it('updating a CLEAR field (mergedInto): plain path, enc UNCHANGED (no re-sealing)', async () => {
    const { encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    const before = (await db.patients.get(p.id))!.enc
    const u = await encRepos.patients.update(p.id, { mergedInto: 'autre-id' }, ctx)
    const after = (await db.patients.get(p.id))!.enc

    expect(after).toEqual(before)
    expect(u.version).toBe(2)
    expect(u.mergedInto).toBe('autre-id')
  })

  it('fail-closed: WITHOUT a DEK, sealed creates THROW (no silent cleartext)', async () => {
    await seedSite('CSK')
    const plainRepos = makeRepositories(db)
    await expect(plainRepos.patients.create(patientDraft, ctx)).rejects.toMatchObject({
      name: 'SealingRequiredError',
      code: 'SEALING_REQUIRED',
    })
  })

  it('allowCleartextWrites permits CLEAR writes without a DEK (benches)', async () => {
    await seedSite('CSK')
    const plainRepos = makeRepositories(db, undefined, undefined, { allowCleartextWrites: true })
    const p = await plainRepos.patients.create(patientDraft, ctx)
    const row = await db.patients.get(p.id)
    expect(row?.enc).toBeUndefined()
    expect(row?.family).toBe('Traoré')
  })

  it('mergePatients works WITH sealing (no decryption inside the transaction)', async () => {
    const { encRepos } = await sealedSetup()
    const a = await encRepos.patients.create(patientDraft, ctx)
    const b = await encRepos.patients.create({ ...patientDraft, family: 'Konaté' }, ctx)

    const merged = await mergePatients(db, encRepos, a.id, b.id, ctx)
    expect(merged.id).toBe(b.id)
    expect(merged.del).toBe(1)
    expect(merged.mergedInto).toBe(a.id)
    expect((await db.patients.get(b.id))?.enc).toBeDefined()
  })

  it('search through the in-memory index DECRYPTS the sealed record (by name and by number)', async () => {
    const { kp, encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    // Index rebuild decrypts under the DEK — search still works when plaintext is gone at rest.
    const index = await buildPatientIndex(db, kp)
    expect(index.search('Traoré').patients.some((r) => r.id === p.id)).toBe(true)
    expect(index.search(p.readableId).patients.some((r) => r.id === p.id)).toBe(true)
  })

  it('stale optimistic write on the sealed path → StaleWriteError', async () => {
    const { encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    await encRepos.patients.update(p.id, { family: 'Diallo' }, ctx)
    await expect(
      encRepos.patients.update(p.id, { family: 'Koné' }, ctx, { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(StaleWriteError)
  })

  it('REFUSES to modify a sealed field WITHOUT a DEK on an encrypted row (no silent data loss)', async () => {
    const { dek, kp, encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    kp.clear()
    await expect(encRepos.patients.update(p.id, { family: 'Diallo' }, ctx)).rejects.toBeInstanceOf(
      SealedRecordLockedError,
    )
    const row = await db.patients.get(p.id)
    expect(row?.enc).toBeDefined()
    expect(row?.family).toBeUndefined()
    const opened = await openRecord<Record<string, unknown>>(dek, 'Patient', p.id, row!.enc!)
    expect(opened.family).toBe('Traoré')
  })

  it('allows a CLEAR field update (mergedInto) WITHOUT a DEK: envelope kept, nothing lost', async () => {
    const { kp, encRepos } = await sealedSetup()
    const p = await encRepos.patients.create(patientDraft, ctx)
    const encBefore = (await db.patients.get(p.id))!.enc
    kp.clear()
    // mergedInto is clear (outside enc) → plain path allowed without a DEK; envelope intact.
    const u = await encRepos.patients.update(p.id, { mergedInto: 'autre-id' }, ctx)
    expect(u.mergedInto).toBe('autre-id')
    expect((await db.patients.get(p.id))?.enc).toEqual(encBefore)
  })
})
