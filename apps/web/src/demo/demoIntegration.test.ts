/**
 * This suite writes SEALED, under a session DEK.
 *
 * `family` and `status` are sealed fields: looking a patient up by `family`, or filtering
 * encounters on `status`, over raw rows finds nobody. Reads go through the repository.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { PatientIndex } from '@/repo/patientIndex'
import { seedDemoData } from './demoSeed'
import { MIN_TREND_VISITS } from './demoLongitudinal'
import { listEncounters, encounterObservations, patientObservations } from '@/repo/clinical'
import { buildPatientVitals, isBloodPressureSeries, isVitalSeries } from '@/clinical/vitalsSeries'
import { exportPatientFhir } from '@/repo/fhirExport'
import { mergePatients } from '@/repo/patients'
import { evaluateAlerts, suggestRiskLevel } from '@/clinical/alerts'
import { checkPlausibility, hasBlockingPlausibility } from '@/clinical/plausibility'
import {
  buildSnisReport,
  type SnisDiagnosis,
  type SnisEncounter,
  type SnisObservation,
} from '@/reports/snis'
import { exportableDiagnosisObservations } from '@/repo/researchData'
import { diagnosisIcd10 } from '@/clinical/registry'
import { ForbiddenError } from '@kenelafia/api-contract'
import { SINGLETON } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import type { WriteContext } from '@/repo/repository'
import { addDays } from '@/clinical/obstetric'
import { nowIso } from '@/core/clock'

// Morbidity counts ICD-10 codes, which only an operator's coding pack supplies: this one holds
// made-up codes from U90–U99 (assigned to no diagnosis) for two diagnoses the demo records.
vi.mock('@/clinical/coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: {
      'VS_DIAGNOSTIC_GENERAL/PALUDISME': 'U99.0',
      'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1',
    },
  },
}))

/**
 * FILE-LEVEL TIMEOUT, same reason as `demoSeed.test.ts`.
 *
 * This suite seeds the FULL demo cohort through the real path, sealed under a session DEK: every
 * record crosses a real AES-GCM. Alone it takes seconds; under the parallel load of the whole suite
 * CPU contention pushes it past the default timeout, but only in a full-suite run, never when
 * running the file alone — a failure mode the default per-test timeout would not catch reliably.
 */
// `hookTimeout` too: the heavy work is in `beforeAll` (full v8 seed under AES-GCM), and a test
// timeout does not cover hooks.
// Budget matches `demoExhaustiveCoverage.test.ts`: v8 encrypts ~19 records × many surfaces, which
// needs more headroom under parallel CI load than running the file alone.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 400_000 })

/**
 * PROOF that the app's TRIGGERS, ACTIONS and QUALITY CHECKS really work ON THE DEMONSTRATION DATA
 * (not only in isolation). The whole demo is seeded, then the very functions the UI calls are
 * exercised against the seeded cohort: alert engine, plausibility, RBAC guards, identifying FHIR
 * export, aggregated SNIS reporting.
 */

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
let repos: Repositories
let kp: SessionKeyProvider
let index: PatientIndex

const admin: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}
const physician: WriteContext = { ...admin, role: 'Physician' }

/**
 * Seeded ONCE for the file, not per test.
 *
 * WHY: `seedDemoData` writes the whole demonstration cohort through the sealed
 * repositories, so every record costs an AES-GCM encryption. Re-running it for
 * each of the 7 tests would do that work 7 times over and make this file the
 * slowest in the suite.
 *
 * SAFE because every test here READS: the only mutating call, `mergePatients`,
 * is asserted to reject with ForbiddenError, so it leaves no trace.
 *
 * CONTRACT for whoever adds a test below: if it MUTATES the seeded data, it must
 * seed its own database instead of reusing this one — otherwise it silently
 * changes what the tests after it observe.
 *
 * The explicit budget is not padding for a slow machine: encryption is
 * deliberately expensive, the v8 exhaustive layer multiplies every surface, and
 * this hook competes with the rest of the suite for CPU. Vitest's default
 * timeout holds when the file runs alone and breaks under CI load, turning a
 * healthy suite red for reasons unrelated to the code under test. If seeding
 * ever approaches the 400 s ceiling, something is genuinely wrong and the
 * timeout should fire.
 */
beforeAll(async () => {
  dbName = `kenelafia-demo-integ-${dbCounter++}`
  db = openDb(dbName)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: admin.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: admin.userId,
  })
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  index = new PatientIndex()
  index.replaceAll([])
  await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })
}, 400_000)
afterAll(async () => {
  db.close()
  await Dexie.delete(dbName)
})

async function findPatient(family: string): Promise<Patient> {
  // Through the repository: `family` is sealed, so matching on a raw row never finds anyone.
  const p = (await repos.patients.listActive()).find((x) => x.family === family)
  if (!p) throw new Error(`demo patient not found: ${family}`)
  return p
}

/** Map of {conceptCode: value} for a visit's active observations (the alert engine's input). */
async function encounterValues(encounterId: string): Promise<Record<string, unknown>> {
  const obs = await encounterObservations(db, repos, encounterId)
  return Object.fromEntries(obs.map((o) => [o.conceptCode, o.value]))
}

describe('Demo — the ALERT engine fires on the seeded vitals', () => {
  it('abnormal CPN3 (Konaté) → CRITICAL alert; normal CPN1 → no serious alert', async () => {
    const konate = await findPatient('Konaté')
    const encounters = await listEncounters(db, repos, konate.id)
    const byType = (t: string) => encounters.find((e) => e.type.text?.includes(t))

    const cpn3 = byType('3e CPN')
    const cpn1 = byType('1re CPN')
    expect(cpn3).toBeDefined()
    expect(cpn1).toBeDefined()

    // A CPN is a visit of a pregnancy: the screen evaluates it with the antenatal thresholds.
    const alerts3 = evaluateAlerts(await encounterValues(cpn3!.id), { pregnant: true })
    expect(alerts3.some((a) => a.level === 'critical')).toBe(true)
    expect(suggestRiskLevel(alerts3)).toBe('ELEVE')

    const serious1 = evaluateAlerts(await encounterValues(cpn1!.id), { pregnant: true }).filter(
      (a) => a.level !== 'info',
    )
    expect(serious1).toHaveLength(0)
  })
})

describe('Demo — plausibility QUALITY CHECK', () => {
  it('flags an out-of-range value, blocks an impossible one, lets a normal one through', () => {
    // Out of range (BP 400) → flagged (warning); fetal heart rate 500 → BLOCKING (hard bound); normal → nothing.
    expect(checkPlausibility({ 'ta-systolique': 400 }).length).toBeGreaterThan(0)
    expect(hasBlockingPlausibility(checkPlausibility({ 'frequence-cardiaque-foetale': 500 }))).toBe(true)
    expect(checkPlausibility({ 'ta-systolique': 118, poids: 62 })).toHaveLength(0)
  })
})

describe('Demo — RBAC GUARDS (hard refusals) on the cohort', () => {
  it('a physician can neither merge a record nor export one as FHIR', async () => {
    const a = await findPatient('Sidibé')
    const b = await findPatient('Cissé')
    const actor = { siteId: physician.siteId, deviceId: physician.deviceId, userId: physician.userId }

    const before = await repos.patients.listActive()

    await expect(mergePatients(db, repos, a.id, b.id, physician)).rejects.toBeInstanceOf(ForbiddenError)
    await expect(
      exportPatientFhir(db, repos, a.id, {
        role: 'Physician',
        permissionOverrides: null,
        actor: { ...actor, role: 'Physician' },
        reason: 'rbac-deny',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError)

    // The guard must block BEFORE any write, not merely report an error afterwards. Asserted here
    // rather than assumed, because the cohort is seeded once for the file: a merge that slipped
    // through would tombstone a patient and silently corrupt every test that runs after this one.
    const after = await repos.patients.listActive()
    expect(after).toHaveLength(before.length)
    expect(after.map((p) => p.id).sort()).toEqual(before.map((p) => p.id).sort())
    expect(after.every((p) => p.mergedInto == null)).toBe(true)
  })
})

describe('Demo — ACTION: identifying FHIR export', () => {
  it('produces a coherent bundle for a patient under follow-up (admin)', async () => {
    const konate = await findPatient('Konaté')
    const actor = {
      siteId: admin.siteId,
      deviceId: admin.deviceId,
      userId: admin.userId,
      role: 'ItAdmin',
    }
    const result = await exportPatientFhir(db, repos, konate.id, {
      role: 'ItAdmin',
      permissionOverrides: null,
      actor,
      reason: 'demo integration export',
    })
    expect(result.observationCount).toBeGreaterThan(0) // her CPN vitals are included
    expect(result.bundle.entry.length).toBeGreaterThan(1) // Patient + clinical resources
    expect(result.bundle.resourceType).toBe('Bundle')
  })
})

describe('Demo — vitals trend CHARTS (patient journey)', () => {
  it('Konaté (ongoing pregnancy): 3 recent CPN visits — weight chart + derived BMI', async () => {
    const konate = await findPatient('Konaté')
    const [encounters, observations] = await Promise.all([
      listEncounters(db, repos, konate.id),
      patientObservations(db, repos, konate.id),
    ])
    const cpnFinished = encounters
      .filter((e) => e.status === 'finished' && (e.type.text?.includes('CPN') ?? false))
      .sort((a, b) => a.periodStart.localeCompare(b.periodStart))
    const lastThreeCpn = cpnFinished.slice(-3)
    expect(lastThreeCpn).toHaveLength(3)
    const cpnWeights = lastThreeCpn.map((enc) => {
      const obs = observations.find((o) => o.encounterId === enc.id && o.conceptCode === 'poids')
      return obs?.value as number
    })
    expect(cpnWeights).toEqual([62, 65, 68])

    const series = buildPatientVitals(encounters, observations)
    // Derived BMI present (the chart that was asked for) — absent from the pregnancy flowsheet.
    expect(series.some((s) => isVitalSeries(s) && s.conceptCode === 'imc')).toBe(true)
    // Combined blood pressure (systolic + diastolic aligned across the 3 CPN visits).
    expect(series.some((s) => isBloodPressureSeries(s))).toBe(true)
  })

  it('every active record has ≥ 3 points on at least one chart (longitudinal simulation)', async () => {
    const patients = await repos.patients.listActive()
    expect(patients.length).toBeGreaterThan(0)

    for (const patient of patients) {
      const [encounters, observations] = await Promise.all([
        listEncounters(db, repos, patient.id),
        patientObservations(db, repos, patient.id),
      ])
      const finished = encounters.filter((e) => e.status === 'finished')
      expect(finished.length, `${patient.family}: not enough completed visits`).toBeGreaterThanOrEqual(
        MIN_TREND_VISITS,
      )

      const series = buildPatientVitals(encounters, observations)
      const chartable = series.filter(
        (s) =>
          (isVitalSeries(s) && s.points.length >= MIN_TREND_VISITS) ||
          (isBloodPressureSeries(s) && s.points.length >= MIN_TREND_VISITS),
      )
      expect(
        chartable.length,
        `${patient.family}: no trend with ${MIN_TREND_VISITS}+ points`,
      ).toBeGreaterThan(0)
    }
  })
})

describe('Demo — aggregated SNIS REPORTING on the cohort', () => {
  it('counts CPN contacts over the period covering the seeded visits', async () => {
    const today = nowIso().slice(0, 10)
    const encounters = await repos.encounters.listActive()
    const observations = await repos.observations.listActive()

    // Coded diagnoses resolved to ICD-10 through the SSOT (the same path the SNIS panel takes).
    const diagnoses: SnisDiagnosis[] = []
    for (const o of exportableDiagnosisObservations(observations)) {
      const icd10 = diagnosisIcd10(o.conceptCode, o.value as string)
      if (icd10) diagnoses.push({ icd10, date: o.effectiveDateTime })
    }
    const report = buildSnisReport(
      {
        siteName: 'CSCOM Test',
        periodStart: addDays(today, -400), // covers every seeded visit (which go back to -154 d)
        periodEnd: today,
        encounters: encounters.map((e): SnisEncounter => ({
          patientId: e.patientId,
          typeText: e.type.text ?? '',
          date: e.periodStart,
          finished: e.status === 'finished',
        })),
        observations: observations.map((o): SnisObservation => ({
          patientId: o.patientId,
          conceptCode: o.conceptCode,
          value: o.value,
          date: o.effectiveDateTime,
        })),
        diagnoses,
      },
      { discloseDiagnoses: true }, // this test checks the AGGREGATION (the barrier is tested separately)
    )

    // At least one aggregated indicator is strictly positive (CPN visits really did happen in the demo).
    expect(report.indicators.some((i) => i.value > 0)).toBe(true)
    // Total consultations > CPN alone (the demo also contains general medicine).
    const total = report.indicators.find((i) => i.key === 'consultations_total')?.value ?? 0
    const cpn = report.indicators.find((i) => i.key === 'cpn_contacts')?.value ?? 0
    expect(total).toBeGreaterThan(cpn)
    // Coded morbidity aggregates every coded diagnosis in the period, one row per ICD-10 code.
    //
    // DERIVED from the diagnoses that went in, not hard-coded: pinning a literal total tests the
    // seed's size, not the aggregation, and breaks every time the cohort changes — while `>= 3`
    // would stop testing the aggregation at all. Counting the input and requiring the report to
    // match is exact AND stable.
    const expected = new Map<string, number>()
    for (const d of diagnoses) {
      if (d.date < addDays(today, -400) || d.date.slice(0, 10) > today) continue
      expected.set(d.icd10, (expected.get(d.icd10) ?? 0) + 1)
    }
    expect(expected.get('U99.0'), 'the demo codes no malaria episode at all').toBeGreaterThan(0)
    expect(report.morbidity.find((m) => m.icd10 === 'U99.0')?.count).toBe(expected.get('U99.0'))
    // Pre-eclampsia stays a single case: it is Konaté's CPN3, and no other record codes it.
    expect(report.morbidity.find((m) => m.icd10 === 'U98.1')?.count).toBe(expected.get('U98.1'))
    expect(expected.get('U98.1')).toBe(1)
    expect(report.morbidity.length).toBe(expected.size)
  })
})
