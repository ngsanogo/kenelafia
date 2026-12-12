/**
 * Writes sealed, under a session DEK, as in production — a suite built without a key provider
 * would stay blind to the whole class of at-rest-encryption bugs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import {
  mergePatients,
  resolveMerged,
  mergedAliasIds,
  survivorIdOf,
  survivorLookup,
  withAbsorbedIds,
} from './patients'
import { buildPatientIndex } from './patientIndex'
import { ForbiddenError } from '@kenelafia/api-contract'
import { PatientMergeError } from '@kenelafia/domain/errors'
import { listAccessLog } from './accessLog'
import { listEncounters, observationSeries, startEncounter, recordObservation } from './clinical'
import { loadPatientBundles } from './researchData'
import { openPregnancy, listPregnancies } from './pregnancy'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { Draft } from './repository'
import type { Patient } from '@kenelafia/domain/entities'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

function draft(family: string, given: string[], over: Partial<Patient> = {}): Draft<Patient, never> {
  return {
    family,
    given,
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    ...over,
  } as Draft<Patient, never>
}

beforeEach(async () => {
  dbName = `test-patients-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('findDuplicates (in-memory index) — non-blocking suggestion', () => {
  it('spots a near-homonym (accent) via the phonetic key', async () => {
    await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const index = await buildPatientIndex(db, kp)
    const dups = index.findDuplicates({ family: 'Traore', given: ['Awa'], birthDate: '1994-05-02' })
    expect(dups).toHaveLength(1)
    expect(dups[0].match.level).toBe('exact')
  })

  it('spots a duplicate by phone number even when the name differs on the phonetic key', async () => {
    const created = await repos.patients.create(
      draft('Diallo', ['Aïssata'], { phone: '06 11 22 33' }),
      ctx,
    )
    const index = await buildPatientIndex(db, kp)
    const dups = index.findDuplicates({
      family: 'Diallo',
      given: ['Aissata'],
      birthDate: '1994-05-02',
      phone: '+223 06 11 22 33',
    })
    expect(dups.map((d) => d.patient.id)).toEqual([created.id])
    expect(dups[0].match.reasons).toContain('samePhone')
  })

  it('does not flag the record being edited as its own duplicate (excludeId)', async () => {
    const p = await repos.patients.create(draft('Konaté', ['Fatoumata']), ctx)
    const index = await buildPatientIndex(db, kp)
    const dups = index.findDuplicates({
      family: 'Konaté',
      given: ['Fatoumata'],
      birthDate: '1994-05-02',
      excludeId: p.id,
    })
    expect(dups).toHaveLength(0)
  })

  it('suggests nothing for a name with no resemblance', async () => {
    await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const index = await buildPatientIndex(db, kp)
    const dups = index.findDuplicates({ family: 'Ndiaye', given: ['Ousmane'] })
    expect(dups).toHaveLength(0)
  })

  it('matches a compound name even with a particle reordered/dropped (per-token phonetic key)', async () => {
    const created = await repos.patients.create(draft('Ba Diallo', ['Aminata']), ctx)
    const index = await buildPatientIndex(db, kp)
    // Reversed order — a SINGLE phonetic key (concatenated name) would miss this duplicate.
    const reordered = index.findDuplicates({
      family: 'Diallo Ba',
      given: ['Aminata'],
      birthDate: '1994-05-02',
    })
    expect(reordered.map((d) => d.patient.id)).toEqual([created.id])
    // Particle dropped — "Diallo" shares a phonetic token with "Ba Diallo".
    const dropped = index.findDuplicates({
      family: 'Diallo',
      given: ['Aminata'],
      birthDate: '1994-05-02',
    })
    expect(dropped.map((d) => d.patient.id)).toEqual([created.id])
  })
})

describe('search (in-memory index) — record number & name', () => {
  it('finds by name prefix (accent-insensitive)', async () => {
    await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    await repos.patients.create(draft('Sangaré', ['Mariam']), ctx)
    const res = (await buildPatientIndex(db, kp)).search('traor').patients
    expect(res.map((p) => p.familyNormalized)).toContain('traore')
    expect(res).toHaveLength(1)
  })

  it('finds by record number', async () => {
    const p = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const res = (await buildPatientIndex(db, kp)).search(p.readableId).patients
    expect(res.map((x) => x.id)).toContain(p.id)
  })

  it('empty query → recent records', async () => {
    await repos.patients.create(draft('A', ['x']), ctx)
    await repos.patients.create(draft('B', ['y']), ctx)
    const res = (await buildPatientIndex(db, kp)).search('').patients
    expect(res).toHaveLength(2)
  })

  it('does not return deleted records', async () => {
    const p = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    await repos.patients.softDelete(p.id, 'test', ctx)
    // The index only loads active records → the tombstone is excluded.
    expect((await buildPatientIndex(db, kp)).search('traor').patients).toHaveLength(0)
  })
})

describe('mergePatients — non-destructive merge (real oracles)', () => {
  const actor = {
    siteId: ctx.siteId,
    deviceId: ctx.deviceId,
    userId: ctx.userId,
    userName: 'Dr Sup',
    role: 'ItAdmin' as const,
  }

  async function merge(
    primaryId: string,
    secondaryId: string,
    writeCtx: WriteContext = ctx,
  ): Promise<Patient> {
    return mergePatients(db, repos, primaryId, secondaryId, writeCtx, {
      actor: { ...actor, role: writeCtx.role, userId: writeCtx.userId },
    })
  }

  it('S1: links secondary to primary, hides it, keeps both UUIDs, does NOT copy identity fields', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa'], { phone: '00 00 00 01' }), ctx)
    const secondary = await repos.patients.create(
      draft('Traore', ['Awa'], { phone: '00 00 00 02' }),
      ctx,
    )

    const merged = await merge(primary.id, secondary.id)
    expect(merged.id).toBe(secondary.id)
    expect(merged.mergedInto).toBe(primary.id)
    expect(merged.del).toBe(1)
    expect(merged.deletedAt).toBeTruthy()

    // Both UUIDs still exist (reversible merge).
    expect((await db.patients.get(primary.id))?.id).toBe(primary.id)
    expect((await db.patients.get(secondary.id))?.id).toBe(secondary.id)
    expect((await db.patients.get(secondary.id))?.mergedInto).toBe(primary.id)

    // Primary stays active; secondary is hidden from active reads.
    expect((await repos.patients.get(primary.id))?.id).toBe(primary.id)
    expect(await repos.patients.get(secondary.id)).toBeUndefined()
    expect((await resolveMerged(repos, secondary.id))?.id).toBe(primary.id)

    // Link-only: survivor identity is NOT overwritten by the secondary.
    const survivor = await repos.patients.get(primary.id)
    expect(survivor?.phone).toBe('00 00 00 01')
    expect(survivor?.family).toBe('Traoré')
  })

  it('S#79: unions the duplicate’s identifiers onto the survivor — a number only it carried stays findable', async () => {
    const primary = await repos.patients.create(
      draft('Traoré', ['Awa'], { identifiers: [{ system: 'nina', value: '12345678901234N' }] }),
      ctx,
    )
    const secondary = await repos.patients.create(
      draft('Traore', ['Awa'], { identifiers: [{ system: 'insurance', value: 'AMO-99' }] }),
      ctx,
    )

    await merge(primary.id, secondary.id)

    // The survivor now carries BOTH: its own NINA and the number only the duplicate held.
    const survivor = await repos.patients.get(primary.id)
    const values = (survivor!.identifiers ?? []).map((i) => i.value)
    expect(values).toContain('12345678901234N')
    expect(values).toContain('AMO-99')

    // Persisted and searchable after a full index rebuild: the insurance
    // number the absorbed duplicate carried resolves to the survivor, not to nobody.
    const found = (await buildPatientIndex(db, kp)).search('AMO-99').patients
    expect(found.map((p) => p.id)).toEqual([primary.id])
  })

  it('S#79b: a merge adds no duplicate identifier and no needless write when nothing is gained', async () => {
    const shared = [{ system: 'insurance' as const, value: 'AMO-77' }]
    const primary = await repos.patients.create(draft('Traoré', ['Awa'], { identifiers: shared }), ctx)
    const secondary = await repos.patients.create(
      // Same number, different spelling: the tolerant key sees them as one, so nothing is gained.
      draft('Traore', ['Awa'], { identifiers: [{ system: 'insurance', value: 'amo 77' }] }),
      ctx,
    )
    const versionBefore = (await repos.patients.get(primary.id))?.version

    await merge(primary.id, secondary.id)

    const survivor = await repos.patients.get(primary.id)
    expect((survivor!.identifiers ?? []).map((i) => i.value)).toEqual(['AMO-77'])
    // No gain ⇒ no identifier write on the survivor ⇒ its version is untouched by the merge.
    expect(survivor?.version).toBe(versionBefore)
  })

  it('S#79c: a merge cut before the identifiers were carried over carries them when done again', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const secondary = await repos.patients.create(
      draft('Traore', ['Awa'], { identifiers: [{ system: 'insurance', value: 'AMO-99' }] }),
      ctx,
    )
    const cut = vi.spyOn(repos.patients, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(merge(primary.id, secondary.id)).rejects.toThrow('power cut')
    cut.mockRestore()
    // The duplicate is still there to merge: the tombstone is the merge's last write.
    expect((await repos.patients.get(secondary.id))?.id).toBe(secondary.id)

    await merge(primary.id, secondary.id)
    expect(await repos.patients.get(secondary.id)).toBeUndefined()
    const survivor = await repos.patients.get(primary.id)
    expect((survivor!.identifiers ?? []).map((i) => i.value)).toEqual(['AMO-99'])
  })

  describe('what only the duplicate’s form held', () => {
    const merged = async (own: Partial<Patient>, absorbed: Partial<Patient>) => {
      const primary = await repos.patients.create(draft('Traoré', ['Awa'], own), ctx)
      const secondary = await repos.patients.create(draft('Traore', ['Awa'], absorbed), ctx)
      const versionBefore = primary.version
      await merge(primary.id, secondary.id)
      const survivor = (await repos.patients.get(primary.id))!
      return { survivor, written: survivor.version !== versionBefore }
    }

    it('carries its allergies, history and directives onto a survivor that says nothing of them', async () => {
      const { survivor } = await merged(
        {},
        {
          allergiesSummary: 'Pénicilline (choc)',
          medicalHistorySummary: 'Drépanocytose',
          advanceDirectivesSummary: 'Document au coffre',
        },
      )
      expect(survivor).toMatchObject({
        allergiesSummary: 'Pénicilline (choc)',
        medicalHistorySummary: 'Drépanocytose',
        advanceDirectivesSummary: 'Document au coffre',
      })
    })

    it('adds them after what the survivor says, even when the two disagree', async () => {
      const { survivor } = await merged(
        { allergiesSummary: 'Aucune allergie connue' },
        { allergiesSummary: 'Pénicilline (choc)' },
      )
      expect(survivor.allergiesSummary).toBe('Aucune allergie connue ; Pénicilline (choc)')
    })

    it('keeps a text that only contains the other: « pas d’allergie à… » is not the allergy', async () => {
      const { survivor } = await merged(
        { allergiesSummary: 'Pas d’allergie à la pénicilline' },
        { allergiesSummary: 'pénicilline' },
      )
      expect(survivor.allergiesSummary).toBe('Pas d’allergie à la pénicilline ; pénicilline')
    })

    it('writes nothing when the two say the same thing', async () => {
      const { survivor, written } = await merged(
        { allergiesSummary: 'Pénicilline', bloodGroup: 'O' },
        { allergiesSummary: ' penicilline ', bloodGroup: 'A' },
      )
      expect(survivor).toMatchObject({ allergiesSummary: 'Pénicilline', bloodGroup: 'O' })
      expect(written).toBe(false)
    })

    it('carries the blood group as one fact, only where nothing is known of it', async () => {
      const known = { bloodGroup: 'A', rhesus: 'positive' } as const
      expect((await merged({ bloodGroup: 'unknown' }, known)).survivor).toMatchObject(known)
      // Half a group from each record would make one that nobody measured.
      const half = (await merged({ bloodGroup: 'O' }, known)).survivor
      expect(half.bloodGroup).toBe('O')
      expect(half.rhesus).toBeUndefined()
    })

    it('carries whom to call, where they live and who pays, where the survivor says nothing', async () => {
      const only: Partial<Patient> = {
        gender: 'female',
        phone: '76 00 11 22',
        village: 'Kati',
        address: 'Rue 12',
        emergencyContactName: 'Issa Traoré',
        emergencyContactPhone: '66 00 11 22',
        coverage: { type: 'amo', payer: 'CANAM', ratePercent: 80 },
        householdId: 'h1',
        householdHead: true,
        adminNotes: 'Préfère le matin',
      }
      expect((await merged({ gender: 'unknown', phone: ' ' }, only)).survivor).toMatchObject(only)
    })

    it('keeps the survivor’s answer, and completes it only when the two agree', async () => {
      const { survivor } = await merged(
        {
          phone: '66 33 44 55',
          village: 'kati',
          emergencyContactName: 'Fatou Traoré',
          bloodGroup: 'O',
        },
        {
          phone: '76 00 11 22',
          village: 'Kati',
          address: 'Rue 12',
          emergencyContactName: 'Issa Traoré',
          emergencyContactPhone: '66 00 11 22',
          bloodGroup: 'O',
          rhesus: 'positive',
        },
      )
      expect(survivor).toMatchObject({
        phone: '66 33 44 55',
        village: 'kati',
        address: 'Rue 12',
        emergencyContactName: 'Fatou Traoré',
        rhesus: 'positive',
      })
      // Another person's number beside the name of the one to call would be worse than none.
      expect(survivor.emergencyContactPhone).toBeUndefined()
    })

    it('carries the mother, unless the survivor’s own birth date rules her out', async () => {
      const mother = await repos.patients.create(
        draft('Coulibaly', ['Mariam'], { gender: 'female', birthDate: '1970-01-01' }),
        ctx,
      )
      const child = { birthDate: '1995-01-01', motherId: mother.id }
      expect((await merged({ birthDate: '1995-01-01' }, child)).survivor.motherId).toBe(mother.id)

      const tooOld = await merged({ birthDate: '1971-01-01' }, child)
      expect(tooOld.survivor.motherId).toBeUndefined()
      expect((await repos.patients.listActive()).map((p) => p.id)).toContain(tooOld.survivor.id)
    })

    it('says them once when a merge cut before its last write is done again', async () => {
      const primary = await repos.patients.create(
        draft('Traoré', ['Awa'], { allergiesSummary: 'Iode' }),
        ctx,
      )
      const secondary = await repos.patients.create(
        draft('Traore', ['Awa'], { allergiesSummary: 'Pénicilline ; latex' }),
        ctx,
      )
      const cut = vi
        .spyOn(repos.patients, 'softDeleteWithClearPatch')
        .mockRejectedValueOnce(new Error('power cut'))
      await expect(merge(primary.id, secondary.id)).rejects.toThrow('power cut')
      cut.mockRestore()

      await merge(primary.id, secondary.id)

      expect((await repos.patients.get(primary.id))?.allergiesSummary).toBe('Iode ; Pénicilline ; latex')
    })

    it('refuses the merge to someone who may not read the record, before any write', async () => {
      const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
      const secondary = await repos.patients.create(draft('Traore', ['Awa']), ctx)
      const blind: WriteContext = {
        ...ctx,
        permissionOverrides: { grant: [], revoke: ['clinical:read'] },
      }
      await expect(merge(primary.id, secondary.id, blind)).rejects.toBeInstanceOf(ForbiddenError)
      expect(await repos.patients.get(secondary.id)).toMatchObject({ id: secondary.id, del: 0 })
    })
  })

  it('S1b: absorbed ANC history stays visible on the survivor without repointing rows', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const secondary = await repos.patients.create(draft('Traore', ['Awa']), ctx)

    const preg = await openPregnancy(db, repos, secondary.id, { lmp: '2026-01-01' }, ctx)
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId: secondary.id,
        pregnancyId: preg.id,
        typeCode: 'CPN1',
        typeLabel: '1re CPN',
        at: '2026-04-01',
        lmp: '2026-01-01',
      },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: secondary.id,
        pregnancyId: preg.id,
        conceptCode: 'poids',
        value: 61,
        effectiveDateTime: '2026-04-01',
      },
      ctx,
    )

    expect(await listEncounters(db, repos, primary.id)).toHaveLength(0)

    await merge(primary.id, secondary.id)

    expect((await listEncounters(db, repos, primary.id)).map((e) => e.id)).toContain(enc.id)
    expect((await observationSeries(db, repos, primary.id, 'poids')).map((o) => o.value)).toContain(61)
    expect((await listPregnancies(db, repos, primary.id)).map((p) => p.id)).toContain(preg.id)

    // Append-only: clinical rows keep the secondary patientId.
    const rawObs = await db.observations.toArray()
    expect(rawObs.every((o) => o.patientId === secondary.id)).toBe(true)
    expect(await mergedAliasIds(db, primary.id)).toEqual(
      expect.arrayContaining([primary.id, secondary.id]),
    )
  })

  it('S1c: research bundles carry the absorbed duplicate’s rows (merge-aware export, #audit)', async () => {
    const survivor = await repos.patients.create(draft('Koné', ['Ami']), ctx)
    const dup = await repos.patients.create(draft('Kone', ['Ami']), ctx)
    const preg = await openPregnancy(db, repos, dup.id, { lmp: '2026-01-01' }, ctx)
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId: dup.id,
        pregnancyId: preg.id,
        typeCode: 'CPN1',
        typeLabel: '1re CPN',
        at: '2026-04-01',
        lmp: '2026-01-01',
      },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: dup.id,
        pregnancyId: preg.id,
        conceptCode: 'poids',
        value: 61,
        effectiveDateTime: '2026-04-01',
      },
      ctx,
    )
    await merge(survivor.id, dup.id)

    const bundles = await loadPatientBundles(db, repos)
    // The merged-away duplicate is no longer its own bundle, and its clinical rows are attributed to
    // the survivor — without the merge-chain resolution they group under the absent secondary key
    // and vanish from the de-identified export.
    expect(bundles.map((b) => b.patient.id)).not.toContain(dup.id)
    const s = bundles.find((b) => b.patient.id === survivor.id)
    expect(s?.observations.map((o) => o.value)).toContain(61)
    expect(s?.pregnancies.map((p) => p.id)).toContain(preg.id)
    expect(s?.encounters.map((e) => e.id)).toContain(enc.id)
  })

  it('S2: refuses self-merge with a typed PatientMergeError and leaves the record active', async () => {
    const p = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    await expect(merge(p.id, p.id)).rejects.toMatchObject({
      name: 'PatientMergeError',
      reason: 'self',
    })
    expect(await repos.patients.get(p.id)).toMatchObject({ id: p.id, del: 0 })
  })

  it('S3: physician without patient:merge is refused before any write', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const secondary = await repos.patients.create(draft('Traore', ['Awa']), ctx)
    const physician: WriteContext = { ...ctx, role: 'Physician' }
    await expect(merge(primary.id, secondary.id, physician)).rejects.toBeInstanceOf(ForbiddenError)
    expect(await repos.patients.get(secondary.id)).toMatchObject({ id: secondary.id, del: 0 })
    expect((await db.patients.get(secondary.id))?.mergedInto).toBeUndefined()
  })

  it('S4: refuses a missing or soft-deleted primary without touching the secondary', async () => {
    const secondary = await repos.patients.create(draft('Traore', ['Awa']), ctx)
    await expect(merge('00000000-0000-4000-8000-000000000001', secondary.id)).rejects.toMatchObject({
      name: 'PatientMergeError',
      reason: 'primary-not-found',
    })

    const ghost = await repos.patients.create(draft('Ghost', ['A']), ctx)
    await repos.patients.softDelete(ghost.id, 'archive', ctx)
    await expect(merge(ghost.id, secondary.id)).rejects.toMatchObject({
      name: 'PatientMergeError',
      reason: 'primary-not-found',
    })
    expect(await repos.patients.get(secondary.id)).toMatchObject({ id: secondary.id, del: 0 })
  })

  it('S5: refuses a missing or soft-deleted secondary without touching the primary', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    await expect(merge(primary.id, '00000000-0000-4000-8000-000000000002')).rejects.toMatchObject({
      name: 'PatientMergeError',
      reason: 'secondary-not-found',
    })

    const orphan = await repos.patients.create(draft('Orphan', ['B']), ctx)
    await repos.patients.softDelete(orphan.id, 'archive', ctx)
    await expect(merge(primary.id, orphan.id)).rejects.toMatchObject({
      name: 'PatientMergeError',
      reason: 'secondary-deleted',
    })
    expect(await repos.patients.get(primary.id)).toMatchObject({ id: primary.id, del: 0 })
  })

  it('S6: refuses a secondary already merged into a DIFFERENT survivor', async () => {
    const a = await repos.patients.create(draft('A', ['x']), ctx)
    const b = await repos.patients.create(draft('B', ['y']), ctx)
    const c = await repos.patients.create(draft('C', ['z']), ctx)
    await merge(a.id, b.id)

    await expect(merge(c.id, b.id)).rejects.toMatchObject({
      name: 'PatientMergeError',
      reason: 'secondary-already-merged',
    })
    expect((await resolveMerged(repos, b.id))?.id).toBe(a.id)
    expect(await repos.patients.get(c.id)).toMatchObject({ id: c.id, del: 0 })
  })

  it('S6b: merging again into the SAME survivor is idempotent', async () => {
    const a = await repos.patients.create(draft('A', ['x']), ctx)
    const b = await repos.patients.create(draft('B', ['y']), ctx)
    await merge(a.id, b.id)
    const again = await merge(a.id, b.id)
    expect(again.id).toBe(b.id)
    expect(again.mergedInto).toBe(a.id)
    expect(again.del).toBe(1)
  })

  it('S8+S9: resolves primary through an already-merged id to the final survivor', async () => {
    const a = await repos.patients.create(draft('A', ['x']), ctx)
    const b = await repos.patients.create(draft('B', ['y']), ctx)
    const c = await repos.patients.create(draft('C', ['z']), ctx)
    const d = await repos.patients.create(draft('D', ['w']), ctx)

    await merge(a.id, b.id) // B → A
    await merge(a.id, c.id) // C → A
    // D "into B" must attach to A (auto-resolve primary).
    await merge(b.id, d.id)

    expect((await resolveMerged(repos, b.id))?.id).toBe(a.id)
    expect((await resolveMerged(repos, c.id))?.id).toBe(a.id)
    expect((await resolveMerged(repos, d.id))?.id).toBe(a.id)
    // Whichever of them is asked for: a row names the record it was written under.
    for (const asked of [a.id, b.id, d.id]) {
      expect((await mergedAliasIds(db, asked)).sort()).toEqual([a.id, b.id, c.id, d.id].sort())
      expect(await survivorIdOf(db, asked)).toBe(a.id)
      expect((await survivorLookup(db))(asked)).toBe(a.id)
    }
    expect((await survivorLookup(db))('unknown')).toBe('unknown')
    expect([...(await withAbsorbedIds(db, new Set([a.id, 'other'])))].sort()).toEqual(
      [a.id, b.id, c.id, d.id, 'other'].sort(),
    )
    expect([...(await withAbsorbedIds(db, new Set(['other'])))]).toEqual(['other'])
    expect(await repos.patients.get(a.id)).toMatchObject({ id: a.id, del: 0 })
  })

  it('S14: successful merge writes an access-log entry with actor and both record ids', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const secondary = await repos.patients.create(draft('Traore', ['Awa']), ctx)
    await merge(primary.id, secondary.id)

    const log = await listAccessLog(db, 20, kp)
    const entry = log.find((e) => e.action === 'merge')
    expect(entry).toMatchObject({
      action: 'merge',
      userId: ctx.userId,
      targetType: 'Patient',
      targetId: primary.id,
      reason: `secondary=${secondary.id}`,
    })
    expect(entry?.targetLabel).toContain(primary.readableId)
    expect(entry?.targetLabel).toContain(secondary.readableId)
  })

  /** Pins fail-closed merge: when the audit entry cannot be written, the merge itself must fail. */
  it('S14b: refuses the merge outright when the audit entry cannot be written', async () => {
    const primary = await repos.patients.create(draft('Touré', ['Sira']), ctx)
    const secondary = await repos.patients.create(draft('Toure', ['Sira']), ctx)

    // Only the access-log write fails; everything else behaves normally, so a pass here cannot
    // come from the merge failing for some unrelated reason.
    const failingDb = {
      ...db,
      accessLog: { add: () => Promise.reject(new Error('disk full')) },
    } as unknown as typeof db

    await expect(
      mergePatients(failingDb, repos, primary.id, secondary.id, ctx, {
        actor,
      }),
    ).rejects.toThrow(/disk full/)

    // The refusal must be real, not cosmetic: the duplicate is still a live, unmerged record —
    // asserting the throw alone would also pass a version that threw after writing.
    const untouched = await repos.patients.get(secondary.id)
    expect(untouched?.mergedInto).toBeUndefined()
    expect(untouched?.deletedAt ?? null).toBeNull()
  })

  /** Pins that the audit trail is written even without an explicit `audit.actor`, falling back to `ctx`. */
  it('S14c: writes the trail even when no explicit actor is supplied', async () => {
    const primary = await repos.patients.create(draft('Coulibaly', ['Fanta']), ctx)
    const secondary = await repos.patients.create(draft('Coulibali', ['Fanta']), ctx)

    await mergePatients(db, repos, primary.id, secondary.id, ctx)

    const entry = (await listAccessLog(db, 20, kp)).find(
      (e) => e.action === 'merge' && e.targetId === primary.id,
    )
    expect(entry).toBeDefined()
    expect(entry?.userId).toBe(ctx.userId)
    // The label pairs both records' numbers: sealed on disk, whatever the caller passed.
    expect(entry?.targetLabel).toContain('←')
    expect(JSON.stringify(await db.accessLog.toArray())).not.toContain('←')
  })

  it('S15: merge emits one atomic changeLog row (mergedInto + tombstone together)', async () => {
    const primary = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const secondary = await repos.patients.create(draft('Traore', ['Awa']), ctx)
    const before = await db.changeLog.count()
    await merge(primary.id, secondary.id)
    expect(await db.changeLog.count()).toBe(before + 1)
    const mergeEntries = (await db.changeLog.toArray()).filter(
      (e) => e.entityId === secondary.id && (e.seq ?? 0) > before,
    )
    expect(mergeEntries).toHaveLength(1)
    expect(mergeEntries[0].op).toBe('delete')
    expect(mergeEntries[0].changedFields).toEqual(expect.arrayContaining(['mergedInto', 'deletedAt']))
    expect((await db.patients.get(secondary.id))?.mergedInto).toBe(primary.id)
    expect((await db.patients.get(secondary.id))?.del).toBe(1)
  })

  it('refuses with PatientMergeError (not a bare Error) so the UI can branch on reason', async () => {
    const p = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    // Capture the rejection as a value rather than asserting inside a `catch`: an `expect` in a
    // conditional branch that is not taken leaves nothing to fail (`vitest/no-conditional-expect`).
    const err: unknown = await merge(p.id, p.id).then(
      () => new Error('merge resolved instead of rejecting'),
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(PatientMergeError)
    expect((err as PatientMergeError).reason).toBe('self')
  })
})

/**
 * The write-permission guard lives in the repository, not in a service wrapper, because the
 * repository is the one choke point every caller must pass through. These tests drive it directly.
 */
describe('write guard at the repository — no path bypasses it', () => {
  const draft = {
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
  } as never

  it('lets a role holding patient:write create a record', async () => {
    expect((await repos.patients.create(draft, ctx)).id).toBeTruthy()
  })

  it('REFUSES a Cashier on create — patient:read is not patient:write', async () => {
    const cashier = { ...ctx, role: 'Cashier' as const }
    await expect(repos.patients.create(draft, cashier)).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('refuses the UPDATE path too', async () => {
    const saved = await repos.patients.create(draft, ctx)
    const cashier = { ...ctx, role: 'Cashier' as const }
    await expect(repos.patients.update(saved.id, { family: 'Konaté' }, cashier)).rejects.toBeInstanceOf(
      ForbiddenError,
    )
  })

  it('refuses SOFT-DELETE too — deleting is a write (patient:delete was nowhere either)', async () => {
    const saved = await repos.patients.create(draft, ctx)
    const cashier = { ...ctx, role: 'Cashier' as const }
    await expect(repos.patients.softDelete(saved.id, 'test', cashier)).rejects.toBeInstanceOf(
      ForbiddenError,
    )
  })

  it('FAIL-CLOSED: a workstation with no role writes nothing', async () => {
    const roleless = { ...ctx, role: null as never }
    await expect(repos.patients.create(draft, roleless)).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('covers OTHER entities too — the guard is generic, not patient-specific', async () => {
    // This is the whole point of depth: an entity added tomorrow inherits the guard.
    const cashier = { ...ctx, role: 'Cashier' as const }
    await expect(
      repos.observations.create({ patientId: 'p1', conceptCode: 'x' } as never, cashier),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})
