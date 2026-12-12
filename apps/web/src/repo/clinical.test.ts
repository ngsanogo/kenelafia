import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { ForbiddenError } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import {
  openPregnancy,
  closePregnancy,
  correctLmp,
  getCurrentPregnancy,
  listPregnancies,
  OngoingPregnancyExistsError,
} from './pregnancy'
import {
  startEncounter,
  MalformedPerformersError,
  recordObservation,
  saveObservation,
  correctObservation,
  clearObservation,
  findActiveObservation,
  encounterObservations,
  concurrentActiveConceptCodes,
  observationSeries,
  patientObservations,
  withoutSuperseded,
  lastKnownWeightKg,
  finishEncounter,
  markEncounterSensitive,
} from './clinical'
import { readVisitRecord } from './formResponse'
import { lastFinishedVisit } from './patientSummary'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seed() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
}

beforeEach(async () => {
  dbName = `test-clin-${dbCounter++}`
  db = openDb(dbName)
  // Repositories with a DEK: with no key the repository writes in the clear and `conceptCode` reads
  // back off the raw row — the suite would be green while observation upsert is broken in production.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  vi.restoreAllMocks()
  db.close()
  await Dexie.delete(dbName)
})

describe('Pregnancy — lifecycle & invariant', () => {
  it('opens a pregnancy with the EDD derived from the LMP', async () => {
    const preg = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    expect(preg.status).toBe('ongoing')
    expect(preg.edd).toBe('2026-10-08') // LMP + 280 days
    expect(preg.eddMethod).toBe('lmp')
  })

  it('forbids two ongoing pregnancies (invariant)', async () => {
    await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    await expect(openPregnancy(db, repos, patientId, { lmp: '2026-02-01' }, ctx)).rejects.toBeInstanceOf(
      OngoingPregnancyExistsError,
    )
  })

  it('allows a new pregnancy once the previous one is closed', async () => {
    const p1 = await openPregnancy(db, repos, patientId, { lmp: '2025-01-01' }, ctx)
    await closePregnancy(db, repos, p1.id, { outcome: 'completed' }, ctx)
    const p2 = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    expect(p2.status).toBe('ongoing')
    expect((await getCurrentPregnancy(db, repos, patientId))?.id).toBe(p2.id)
  })

  it('correcting the LMP recomputes the EDD', async () => {
    const preg = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    const fixed = await correctLmp(db, repos, preg.id, '2026-01-15', ctx)
    expect(fixed.lmp).toBe('2026-01-15')
    expect(fixed.edd).toBe('2026-10-22')
  })

  /**
   * Pins that reads go through sealed hydration, not raw Dexie rows: `lmp`, `edd`, `gravida` and
   * `para` are sealed, so an unhydrated read would come back empty.
   */
  it('the LMP and the term survive the sealed round-trip', async () => {
    const preg = await openPregnancy(
      db,
      repos,
      patientId,
      { lmp: '2026-01-01', gravida: 3, para: 2 },
      ctx,
    )

    // Ground truth: the obstetric content is NOT in the clear at rest.
    const raw = await db.pregnancies.get(preg.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.lmp).toBeUndefined()
    expect(raw?.status).toBe('ongoing') // status itself stays in the clear (hence the invariant without crypto)

    const current = await getCurrentPregnancy(db, repos, patientId)
    expect(current?.lmp).toBe('2026-01-01')
    expect(current?.edd).toBe('2026-10-08')
    expect(current?.gravida).toBe(3)
    expect(current?.para).toBe(2)

    const all = await listPregnancies(db, repos, patientId)
    expect(all[0]?.lmp).toBe('2026-01-01')
  })
})

describe('Encounter & Observation — append-only', () => {
  it('freezes the gestational age of the encounter', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01', lmp: '2026-01-01' },
      ctx,
    )
    expect(enc.gestationalAgeDays).toBe(90) // 2026-01-01 → 2026-04-01
    expect(enc.type.text).toBe('1re CPN')
  })

  it('lets whoever writes a visit mark it sensitive, and only who may open it lift the mark', async () => {
    const { id } = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'MG', typeLabel: 'Consultation', at: '2026-04-01' },
      ctx,
    )
    const withdrawn: WriteContext = {
      ...ctx,
      role: 'Nurse',
      permissionOverrides: { revoke: ['clinical:read:sensitive'] },
    }
    expect((await markEncounterSensitive(db, repos, id, true, withdrawn)).sensitive).toBe(true)
    await expect(markEncounterSensitive(db, repos, id, false, withdrawn)).rejects.toThrow(ForbiddenError)
    expect((await repos.encounters.get(id))?.sensitive).toBe(true)
    expect((await markEncounterSensitive(db, repos, id, false, ctx)).sensitive).toBe(false)
  })

  it('attributes the visit to the acting clinician as the primary performer', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    expect(enc.performers).toEqual([{ practitionerId: 'user-1', role: 'primary' }])
  })

  it('honours explicit performers when supplied', async () => {
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'CPN1',
        typeLabel: '1re CPN',
        at: '2026-04-01',
        performers: [
          { practitionerId: 'midwife-9', role: 'primary' },
          { practitionerId: 'doctor-3', role: 'supervising' },
        ],
      },
      ctx,
    )
    expect(enc.performers?.map((p) => p.practitionerId)).toEqual(['midwife-9', 'doctor-3'])
  })

  it('rejects a malformed performer list (two primaries)', async () => {
    await expect(
      startEncounter(
        db,
        repos,
        {
          patientId,
          typeCode: 'CPN1',
          typeLabel: '1re CPN',
          at: '2026-04-01',
          performers: [
            { practitionerId: 'a', role: 'primary' },
            { practitionerId: 'b', role: 'primary' },
          ],
        },
        ctx,
      ),
    ).rejects.toBeInstanceOf(MalformedPerformersError)
  })

  it('records an Observation carrying the concept metadata', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    const obs = await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'hauteur-uterine',
        value: 20,
        effectiveDateTime: '2026-04-01',
      },
      ctx,
    )
    expect(obs.valueType).toBe('quantity')
    expect(obs.unit).toBe('cm')
    expect(obs.conceptCode).toBe('hauteur-uterine')
    expect(obs.code.coding).toContainEqual({
      system: 'http://loinc.org',
      code: '11881-0',
      display: 'Uterus Fundal height Tape measure',
    })
  })

  it('rejects an unknown concept', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    await expect(
      recordObservation(
        db,
        repos,
        {
          encounterId: enc.id,
          patientId,
          conceptCode: 'xyz',
          value: 1,
          effectiveDateTime: '2026-04-01',
        },
        ctx,
      ),
    ).rejects.toThrow(/Unknown clinical concept/)
  })

  it('saveObservation: creates, no-ops when identical, corrects when different', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    const input = {
      encounterId: enc.id,
      patientId,
      conceptCode: 'poids',
      value: 60,
      effectiveDateTime: '2026-04-01',
    }
    const first = await saveObservation(db, repos, input, ctx)
    const same = await saveObservation(db, repos, input, ctx)
    expect(same.id).toBe(first.id) // no-op

    const changed = await saveObservation(db, repos, { ...input, value: 62 }, ctx)
    expect(changed.id).not.toBe(first.id)
    expect(changed.supersedes).toBe(first.id)
    // A single ACTIVE Observation for that concept within the encounter.
    const active = await encounterObservations(db, repos, enc.id)
    expect(active).toHaveLength(1)
    expect(active[0].value).toBe(62)
  })

  it('correction: the old one is voided but kept, the new one is active with supersedes', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    const obs = await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'ta-systolique',
        value: 120,
        effectiveDateTime: '2026-04-01',
      },
      ctx,
    )
    const corrected = await correctObservation(db, repos, obs.id, 130, ctx)
    expect(corrected.supersedes).toBe(obs.id)

    const oldRaw = await repos.observations.getIncludingDeleted(obs.id)
    expect(oldRaw?.deletedAt).not.toBeNull() // kept (audit) but voided
    expect(await findActiveObservation(db, repos, enc.id, 'ta-systolique')).toMatchObject({ value: 130 })
  })

  /**
   * A correction is two writes. A cut between them used to leave both values active; the dose check
   * and the visit form could then pick either by id. Readers now treat a value another live row
   * supersedes as inactive, and doing the correction again voids the old one without a second new row.
   */
  describe('a correction cut before the old value is voided', () => {
    async function weightOnVisit() {
      const enc = await startEncounter(
        db,
        repos,
        { patientId, typeCode: 'MG', typeLabel: 'Médecine générale', at: '2026-07-01' },
        ctx,
      )
      const obs = await recordObservation(
        db,
        repos,
        {
          encounterId: enc.id,
          patientId,
          conceptCode: 'poids',
          value: 60,
          effectiveDateTime: '2026-07-01T09:00',
        },
        ctx,
      )
      return { encounterId: enc.id, obs }
    }

    it('readers keep only the corrected value while the old row is still live', async () => {
      const { encounterId, obs } = await weightOnVisit()
      const cut = vi
        .spyOn(repos.observations, 'softDelete')
        .mockRejectedValueOnce(new Error('power cut'))
      await expect(correctObservation(db, repos, obs.id, 65, ctx)).rejects.toThrow('power cut')
      cut.mockRestore()

      const rawLive = (await db.observations.where('encounterId').equals(encounterId).toArray()).filter(
        (o) => o.deletedAt == null,
      )
      expect(rawLive).toHaveLength(2)
      expect(
        withoutSuperseded(await repos.observations.hydrateRows(rawLive)).map((o) => o.value),
      ).toEqual([65])
      expect(await findActiveObservation(db, repos, encounterId, 'poids')).toMatchObject({ value: 65 })
      expect((await encounterObservations(db, repos, encounterId)).map((o) => o.value)).toEqual([65])
      expect((await patientObservations(db, repos, patientId)).map((o) => o.value)).toEqual([65])
      expect((await observationSeries(db, repos, patientId, 'poids')).map((o) => o.value)).toEqual([65])
      expect(await lastKnownWeightKg(db, repos, patientId)).toBe(65)
    })

    it('doing the correction again voids the old value and does not write a second one', async () => {
      const { encounterId, obs } = await weightOnVisit()
      const cut = vi
        .spyOn(repos.observations, 'softDelete')
        .mockRejectedValueOnce(new Error('power cut'))
      await expect(correctObservation(db, repos, obs.id, 65, ctx)).rejects.toThrow('power cut')
      cut.mockRestore()

      const again = await correctObservation(db, repos, obs.id, 65, ctx)
      expect(again.supersedes).toBe(obs.id)
      expect(
        (await db.observations.where('encounterId').equals(encounterId).toArray()).filter(
          (o) => o.deletedAt == null,
        ),
      ).toHaveLength(1)
      const old = await repos.observations.getIncludingDeleted(obs.id)
      expect(old?.deletedAt).not.toBeNull()
      expect(old?.deleteReason).toBe(`Corrected by ${again.id}`)
      expect(await findActiveObservation(db, repos, encounterId, 'poids')).toMatchObject({
        id: again.id,
        value: 65,
      })
    })
  })

  it('concurrent upsert: keeps ≤ 1 active Observation per concept/encounter (no TOCTOU)', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    const input = {
      encounterId: enc.id,
      patientId,
      conceptCode: 'poids',
      value: 70,
      effectiveDateTime: '2026-04-01',
    }
    // Two concurrent writes of the same concept.
    await Promise.all([
      saveObservation(db, repos, input, ctx),
      saveObservation(db, repos, { ...input, value: 71 }, ctx),
    ])
    expect(await encounterObservations(db, repos, enc.id)).toHaveLength(1)
  })

  describe('two workstations that had not synced each wrote the same measure', () => {
    /** Enough runs that the order of random ids cannot hide a wrong choice. */
    const RUNS = 12

    async function twoWeights() {
      const enc = await startEncounter(
        db,
        repos,
        { patientId, typeCode: 'MG', typeLabel: 'Médecine générale', at: '2026-04-01' },
        ctx,
      )
      const base = {
        encounterId: enc.id,
        patientId,
        conceptCode: 'poids',
        effectiveDateTime: '2026-04-01',
      }
      const written = [
        await recordObservation(db, repos, { ...base, value: 60 }, ctx),
        await recordObservation(db, repos, { ...base, value: 62 }, ctx),
      ]
      return { encounterId: enc.id, base, written }
    }

    it('a correction replaces both: it is the only value left, and the one doses are checked with', async () => {
      for (let run = 0; run < RUNS; run++) {
        const { encounterId, base, written } = await twoWeights()
        const saved = await saveObservation(db, repos, { ...base, value: 65 }, ctx)

        expect(await lastKnownWeightKg(db, repos, patientId), 'the weight for doses').toBe(65)
        expect((await encounterObservations(db, repos, encounterId)).map((o) => o.value)).toEqual([65])
        for (const { id } of written) {
          const kept = await repos.observations.getIncludingDeleted(id)
          expect(kept?.deletedAt, 'kept for the audit, voided').not.toBeNull()
          expect(kept?.deleteReason).toBe(`Corrected by ${saved.id}`)
        }
      }
    })

    it('saving the value on screen changes neither: nobody has seen the other', async () => {
      for (let run = 0; run < RUNS; run++) {
        const { encounterId, base } = await twoWeights()
        const before = await encounterObservations(db, repos, encounterId)
        const shown = before.at(-1)
        expect(await findActiveObservation(db, repos, encounterId, 'poids')).toEqual(shown)
        await saveObservation(db, repos, { ...base, value: shown?.value ?? 0 }, ctx)

        expect(await encounterObservations(db, repos, encounterId)).toEqual(before)
      }
    })

    it('names the concurrent concept so the screen can say another value is still active', async () => {
      const { encounterId, written } = await twoWeights()
      const obs = await encounterObservations(db, repos, encounterId)
      expect(concurrentActiveConceptCodes(obs)).toEqual(['poids'])
      expect(obs).toHaveLength(2)
      expect(written.map((o) => o.value).sort()).toEqual([60, 62])
      expect(concurrentActiveConceptCodes(obs.filter((o) => o.id === written[0].id))).toEqual([])
    })

    it('a save compares with the value doses are checked with, whatever the order of ids', async () => {
      for (let run = 0; run < RUNS; run++) {
        const day = `2026-05-${String(10 + run).padStart(2, '0')}`
        const enc = await startEncounter(
          db,
          repos,
          { patientId, typeCode: 'MG', typeLabel: 'Médecine générale', at: day },
          ctx,
        )
        const base = { encounterId: enc.id, patientId, conceptCode: 'poids' }
        await recordObservation(
          db,
          repos,
          { ...base, value: 60, effectiveDateTime: `${day}T09:00` },
          ctx,
        )
        await recordObservation(
          db,
          repos,
          { ...base, value: 62, effectiveDateTime: `${day}T08:00` },
          ctx,
        )

        expect(await lastKnownWeightKg(db, repos, patientId), 'the weight for doses').toBe(60)
        expect((await findActiveObservation(db, repos, enc.id, 'poids'))?.value).toBe(60)
      }
    })

    it('the visit form and the chart summary show the value doses are checked with', async () => {
      for (let run = 0; run < RUNS; run++) {
        const day = `2026-06-${String(10 + run).padStart(2, '0')}`
        const enc = await startEncounter(
          db,
          repos,
          { patientId, typeCode: 'MG', typeLabel: 'Médecine générale', at: day },
          ctx,
        )
        const at = (hour: string) => ({
          encounterId: enc.id,
          patientId,
          effectiveDateTime: `${day}T${hour}`,
        })
        await recordObservation(db, repos, { ...at('09:00'), conceptCode: 'poids', value: 60 }, ctx)
        await recordObservation(db, repos, { ...at('08:00'), conceptCode: 'poids', value: 62 }, ctx)
        await recordObservation(
          db,
          repos,
          { ...at('09:00'), conceptCode: 'motif-consultation', value: 'Toux' },
          ctx,
        )
        await recordObservation(
          db,
          repos,
          { ...at('08:00'), conceptCode: 'motif-consultation', value: 'Fièvre' },
          ctx,
        )
        await finishEncounter(db, repos, enc.id, `${day}T10:00`, ctx)

        expect(await lastKnownWeightKg(db, repos, patientId), 'the weight for doses').toBe(60)
        expect((await readVisitRecord(db, repos, enc.id, 'any-form')).concepts.poids).toBe(60)
        expect((await lastFinishedVisit(db, repos, patientId))?.motive).toBe('Toux')
      }
    })

    it('leaves the other measures of the visit alone', async () => {
      const { encounterId, base } = await twoWeights()
      await recordObservation(db, repos, { ...base, conceptCode: 'taille', value: 160 }, ctx)
      await saveObservation(db, repos, { ...base, value: 65 }, ctx)

      const left = await encounterObservations(db, repos, encounterId)
      expect(Object.fromEntries(left.map((o) => [o.conceptCode, o.value]))).toEqual({
        poids: 65,
        taille: 160,
      })
    })
  })

  it('multiple answers (array): no-op when identical, correction when changed', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    const input = {
      encounterId: enc.id,
      patientId,
      conceptCode: 'signes-danger',
      value: ['FIEVRE', 'CONVULSIONS'],
      effectiveDateTime: '2026-04-01',
    }
    const first = await saveObservation(db, repos, input, ctx)
    const same = await saveObservation(db, repos, { ...input, value: ['FIEVRE', 'CONVULSIONS'] }, ctx)
    expect(same.id).toBe(first.id) // structural equality of the array → no-op
    const changed = await saveObservation(db, repos, { ...input, value: ['FIEVRE'] }, ctx)
    expect(changed.id).not.toBe(first.id)
  })

  it('clearObservation voids (append-only) the active Observation of a concept', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'poids',
        value: 60,
        effectiveDateTime: '2026-04-01',
      },
      ctx,
    )
    await clearObservation(db, repos, enc.id, 'poids', ctx)
    expect(await findActiveObservation(db, repos, enc.id, 'poids')).toBeUndefined()
  })

  it('Observation is append-only: an in-place update() is refused', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
      ctx,
    )
    const obs = await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'poids',
        value: 60,
        effectiveDateTime: '2026-04-01',
      },
      ctx,
    )
    await expect(repos.observations.update(obs.id, { value: 61 }, ctx)).rejects.toThrow(/append-only/)
  })

  it('longitudinal series sorted by clinical date', async () => {
    const preg = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    for (const [date, hu] of [
      ['2026-06-01', 24],
      ['2026-04-01', 16],
      ['2026-05-01', 20],
    ] as const) {
      const enc = await startEncounter(
        db,
        repos,
        {
          patientId,
          pregnancyId: preg.id,
          typeCode: 'CPN',
          typeLabel: 'CPN',
          at: date,
          lmp: '2026-01-01',
        },
        ctx,
      )
      await recordObservation(
        db,
        repos,
        {
          encounterId: enc.id,
          patientId,
          pregnancyId: preg.id,
          conceptCode: 'hauteur-uterine',
          value: hu,
          effectiveDateTime: date,
        },
        ctx,
      )
    }
    const series = await observationSeries(db, repos, patientId, 'hauteur-uterine')
    expect(series.map((o) => o.value)).toEqual([16, 20, 24])
  })
})

describe('lastKnownWeightKg — the dose barrier’s weight input (#63)', () => {
  it('returns undefined when the patient has never been weighed', async () => {
    expect(await lastKnownWeightKg(db, repos, patientId)).toBeUndefined()
  })

  it('returns the most recent weight across visits — a single weighing is enough', async () => {
    const enc1 = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-03-01' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc1.id,
        patientId,
        conceptCode: 'poids',
        value: 52,
        effectiveDateTime: '2026-03-01',
      },
      ctx,
    )
    // One point is enough — `buildPatientVitals` would discard it (needs ≥ 2 to draw a curve). The
    // dose barrier must not inherit that constraint, which is why this accessor exists.
    expect(await lastKnownWeightKg(db, repos, patientId)).toBe(52)

    const enc2 = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN2', typeLabel: '2e CPN', at: '2026-05-01' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc2.id,
        patientId,
        conceptCode: 'poids',
        value: 55,
        effectiveDateTime: '2026-05-01',
      },
      ctx,
    )
    expect(await lastKnownWeightKg(db, repos, patientId)).toBe(55)
  })
})
