/**
 * Writes sealed, under a session DEK. A `.count()` is a safe raw read, but a `.filter()` on a
 * sealed field like `status` runs against the raw (undecrypted) row and silently matches nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  cancelEncounter,
  recordObservation,
  markEncounterSensitive,
  startEncounter,
  saveObservation,
} from './clinical'
import { latestPatientVitals, countFinishedEncounters, lastVisitStarts } from './patientSummary'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
let patientId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  dbName = `test-summary-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  } satisfies SiteSingleton)
  const p = await repos.patients.create(
    {
      family: 'Koné',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1995-03-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('patientSummary', () => {
  it('aggregates the latest vital signs', async () => {
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'VITALS',
        typeLabel: 'Constantes',
        at: '2026-07-01',
      },
      ctx,
    )
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'poids',
        value: 65,
        effectiveDateTime: '2026-07-01',
      },
      ctx,
    )
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'taille',
        value: 170,
        effectiveDateTime: '2026-07-01',
      },
      ctx,
    )
    const v = await latestPatientVitals(db, repos, patientId)
    expect(v.poids).toBe(65)
    expect(v.taille).toBe(170)
    expect(v.imc).toBeCloseTo(22.5, 0)
  })

  describe('each value with its own day (the audit: SpO₂ of 6 Oct shown under 14 Oct)', () => {
    const visitOn = (at: string) =>
      startEncounter(db, repos, { patientId, typeCode: 'VITALS', typeLabel: 'Constantes', at }, ctx)
    const measure = (encounterId: string, at: string, conceptCode: string, value: number) =>
      saveObservation(
        db,
        repos,
        { encounterId, patientId, conceptCode, value, effectiveDateTime: at },
        ctx,
      )

    beforeEach(async () => {
      const oct6 = await visitOn('2026-10-06')
      await measure(oct6.id, '2026-10-06', 'poids', 75.8)
      await measure(oct6.id, '2026-10-06', 'taille', 176)
      await measure(oct6.id, '2026-10-06', 'spo2', 97)
      await measure(oct6.id, '2026-10-06', 'ta-systolique', 140)
      await measure(oct6.id, '2026-10-06', 'ta-diastolique', 90)
      const oct14 = await visitOn('2026-10-14')
      await measure(oct14.id, '2026-10-14', 'poids', 74)
      // A systolic alone on the 14th: no "128/90" joining two readings.
      await measure(oct14.id, '2026-10-14', 'ta-systolique', 128)
    })

    it('dates every value, and the latest of them heads the summary', async () => {
      const v = await latestPatientVitals(db, repos, patientId)
      expect(v.poids).toBe(74)
      expect(v.taille).toBe(176)
      expect(v.spo2).toBe(97)
      expect(v.recordedAt).toBe('2026-10-14')
      expect(v.takenAt).toEqual({
        poids: '2026-10-14',
        taille: '2026-10-06',
        spo2: '2026-10-06',
        imc: '2026-10-06',
        taSystolique: '2026-10-06',
        taDiastolique: '2026-10-06',
      })
    })

    it('computes BMI from one visit’s weight and height, never across two days', async () => {
      // 75.8 / 1.76² = 24.47 → 24.5, the visit of 6 Oct (the 14th has no height).
      expect((await latestPatientVitals(db, repos, patientId)).imc).toBe(24.5)
    })

    it('shows blood pressure as one reading', async () => {
      const v = await latestPatientVitals(db, repos, patientId)
      expect([v.taSystolique, v.taDiastolique]).toEqual([140, 90])
    })

    it('a height taken on the latest visit gives that visit’s BMI', async () => {
      const oct20 = await visitOn('2026-10-20')
      await measure(oct20.id, '2026-10-20', 'poids', 74)
      await measure(oct20.id, '2026-10-20', 'taille', 176)
      const v = await latestPatientVitals(db, repos, patientId)
      // 74 / 1.76² = 23.89 → 23.9
      expect([v.imc, v.takenAt?.imc]).toEqual([23.9, '2026-10-20'])
    })
  })

  it('flags a vital whose visit still holds two active values', async () => {
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'VITALS', typeLabel: 'Constantes', at: '2026-11-01' },
      ctx,
    )
    const base = { encounterId: enc.id, patientId, conceptCode: 'poids' }
    await recordObservation(
      db,
      repos,
      { ...base, value: 70, effectiveDateTime: '2026-11-01T08:00' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      { ...base, value: 72, effectiveDateTime: '2026-11-01T09:00' },
      ctx,
    )
    const v = await latestPatientVitals(db, repos, patientId)
    expect(v.poids).toBe(72)
    expect(v.concurrentConcepts).toEqual(['poids'])
  })

  it('countFinishedEncounters counts finished visits', async () => {
    expect(await countFinishedEncounters(db, repos, patientId)).toBe(0)
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'MG',
        typeLabel: 'MG',
        at: '2026-07-01',
      },
      ctx,
    )
    await repos.encounters.update(enc.id, { status: 'finished', periodEnd: nowIso() }, ctx)
    expect(await countFinishedEncounters(db, repos, patientId)).toBe(1)
  })

  describe('lastVisitStarts', () => {
    const visit = (id: string, at: string) =>
      startEncounter(db, repos, { patientId: id, typeCode: 'MG', typeLabel: 'MG', at }, ctx)
    const otherPatient = (family: string) =>
      repos.patients.create(
        {
          family,
          given: ['Ali'],
          gender: 'male',
          birthDate: '1980-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        ctx,
      )
    const everyone = { mayReadSensitive: true }

    it('gives the newest visit, skips a cancelled one, and leaves out a patient with none', async () => {
      const none = await otherPatient('Sans')
      await visit(patientId, '2026-07-01T09:00:00.000Z')
      const cancelled = await visit(patientId, '2026-07-05T09:00:00.000Z')
      await cancelEncounter(db, repos, cancelled.id, ctx)
      const starts = await lastVisitStarts(db, repos, [patientId, none.id], everyone)
      expect(starts.get(patientId)).toBe('2026-07-01T09:00:00.000Z')
      expect(starts.has(none.id)).toBe(false)
    })

    it('hides a sensitive visit from a reader without the right', async () => {
      await visit(patientId, '2026-07-01T09:00:00.000Z')
      const sensitive = await visit(patientId, '2026-07-10T09:00:00.000Z')
      await markEncounterSensitive(db, repos, sensitive.id, true, ctx)
      expect((await lastVisitStarts(db, repos, [patientId], everyone)).get(patientId)).toBe(
        '2026-07-10T09:00:00.000Z',
      )
      expect(
        (await lastVisitStarts(db, repos, [patientId], { mayReadSensitive: false })).get(patientId),
      ).toBe('2026-07-01T09:00:00.000Z')
    })

    it('counts the visits of a record merged into the patient', async () => {
      const alias = await otherPatient('Doublon')
      await visit(patientId, '2026-07-01T09:00:00.000Z')
      await visit(alias.id, '2026-08-01T09:00:00.000Z')
      await db.patients.update(alias.id, { mergedInto: patientId })
      expect((await lastVisitStarts(db, repos, [patientId], everyone)).get(patientId)).toBe(
        '2026-08-01T09:00:00.000Z',
      )
    })
  })
})
