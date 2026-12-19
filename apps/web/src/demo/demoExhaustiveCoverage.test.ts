/**
 * Oracles for the v8 EXHAUSTIVE coverage layer.
 *
 * ONE seed for the whole file. A demo seed is ~60 s of AES-GCM, and this suite asks two dozen
 * questions of it: seeding per test would multiply that by two dozen for no added signal. Same shape,
 * and the same reason, as `demoIntegration.test.ts` ("a timeout calibrated on an idle
 * machine blames your diff").
 *
 * Every assertion here corresponds to a defect that shipped in the first cut of this layer, and each
 * was proven by sabotage — reintroduce the defect and the named test goes red. They are grouped by the
 * property they defend rather than by the code path, because that is what a reader needs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { PatientIndex } from '@/repo/patientIndex'
import { seedDemoData, type DemoSeedResult } from './demoSeed'
import { DEMO_ACTIVE_AFTER_MERGE, DEMO_SEEDED_NEWBORNS } from '@kenelafia/domain/demoData'
import { DEMO_EXHAUSTIVE_REPEAT, EXHAUSTIVE_VISIT_REASONS } from './demoExhaustiveCoverage'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { WriteContext } from '@/repo/repository'
import { nowIso } from '@/core/clock'
import { addDays } from '@/clinical/obstetric'
import { listFinalReports } from '@/repo/reports'
import { isVisit, listOpenEncounters } from '@/repo/clinical'
import type { Patient } from '@kenelafia/domain/entities'

/** One seed, so the file-level budget is the seed's, not a per-test guess. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 400_000 })

const dbName = 'kenelafia-exhaustive-coverage-test'
let db: KenelafiaDB
let repos: Repositories
let result: DemoSeedResult
let cohort: Patient[]

const admin: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeAll(async () => {
  await Dexie.delete(dbName)
  db = openDb(dbName)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: admin.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: admin.userId,
    // As the demo facility: every module, so that every surface is played.
    moduleFlags: { pharmacy: true, imaging: true, analytics: true, research: true },
  }
  await db.singletons.put(site)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)

  // A real second senior, so the co-signature slice is exercised instead of skipped. The seed must
  // NEVER mint one itself: `ENTITY_WRITE_PERMISSION.User` is null, so a passwordless account created
  // here would be accepted and replicated to every workstation.
  await repos.users.create(
    { id: 'user-2', name: 'Dr Cosignataire', username: 'cosign', role: 'Physician' },
    admin,
  )

  const index = new PatientIndex()
  index.replaceAll([])
  result = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })
  cohort = await repos.patients.listActive()
})

afterAll(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('exhaustive coverage — nothing is written onto a deleted record', () => {
  /**
   * `seedShowcaseTen` merges the Diarra duplicate away and tombstones it. The coverage layer iterated
   * the array captured at CREATION, so that tombstone was still in it and received a full patient's
   * worth of records — encounters, imaging orders, certificates, conditions, a form response,
   * invoices — where no screen will ever show them.
   *
   * Sabotage: iterate `deps.patients` instead of `demoCohort()` and this goes red on every table.
   */
  it('the merged duplicate carries no clinical record from this layer', async () => {
    const merged = (await repos.patients.listDeleted()).filter((p) => p.mergedInto != null)
    expect(merged).toHaveLength(1)
    const ghost = merged[0].id

    // The duplicate legitimately keeps the small history `seedShowcaseTen` gave it BEFORE merging —
    // that history is the point of a merge demo, and the merge repoints nothing. What must
    // be absent is this layer's work. These four surfaces are written by NOTHING else for an adult, so
    // a single row on the tombstone means the stale snapshot is back.
    const imaging = await repos.imagingOrders.listActive()
    expect(imaging.filter((o) => o.patientId === ghost)).toHaveLength(0)
    const certificates = await repos.certificates.listActive()
    expect(certificates.filter((c) => c.patientId === ghost)).toHaveLength(0)
    const conditions = await repos.conditions.listActive()
    expect(conditions.filter((c) => c.patientId === ghost)).toHaveLength(0)
    const forms = await repos.formResponses.listActive()
    expect(forms.filter((f) => f.patientId === ghost)).toHaveLength(0)

    // And it never got the six visits this layer grafts onto every adult.
    const encounters = await repos.encounters.listActive()
    expect(encounters.filter((e) => e.patientId === ghost).length).toBeLessThan(DEMO_EXHAUSTIVE_REPEAT)
  })
})

describe('exhaustive coverage — the audit trail contains no invented correction', () => {
  /**
   * ONE oracle for both ways a seed can destroy its own data invisibly, both ending as a
   * soft-deleted Observation with nothing raised: two writers recording different values for the
   * same (visit, concept) make `saveObservation` supersede the first ("Corrected by <id>"), and a
   * form whose answers omit a concept a prior write set makes `saveFilledForm` CLEAR it (clearing is
   * deliberate — re-saving a form must be able to remove a field — which is exactly why two writers
   * on the same concept must not coexist). A seed must leave NO deleted observation behind.
   *
   * Sabotage: give the form a different `poids` and this count jumps above 0.
   */
  it('deletes none of the observations it writes', async () => {
    const deleted = await repos.observations.listDeleted()
    const byReason = new Map<string, number>()
    for (const o of deleted) {
      const reason = (o.deleteReason ?? '?').startsWith('Corrected by')
        ? 'Corrected by …'
        : (o.deleteReason ?? '?')
      byReason.set(reason, (byReason.get(reason) ?? 0) + 1)
    }
    expect(
      deleted,
      `soft-deleted observations by reason: ${JSON.stringify([...byReason])}`,
    ).toHaveLength(0)
  })

  /**
   * The positive half: every constant the seed intends to record is actually THERE afterwards. The
   * count above is zero if the seed writes nothing at all, so this pins the presence too.
   *
   * Sabotage: drop `temperature` from `formVitals` (leaving `vitals()` to write it) and this goes red
   * at 26/84 rather than 84/84.
   */
  it('every consultation it creates keeps all six constants', async () => {
    const encounters = await repos.encounters.listActive()
    const ours = encounters.filter((e) => e.type?.text === 'Consultation générale')
    const observations = await repos.observations.listActive()
    const forms = await repos.formResponses.listActive()
    const withForm = new Set(forms.map((f) => f.encounterId))
    const mine = ours.filter((e) => withForm.has(e.id))
    expect(mine.length).toBeGreaterThanOrEqual(DEMO_EXHAUSTIVE_REPEAT)

    for (const concept of [
      'poids',
      'taille',
      'ta-systolique',
      'ta-diastolique',
      'temperature',
      'frequence-cardiaque',
    ]) {
      const present = mine.filter((e) =>
        observations.some((o) => o.encounterId === e.id && o.conceptCode === concept),
      )
      expect(
        present.length,
        `${concept} survives on ${present.length}/${mine.length} of this layer's consultations`,
      ).toBe(mine.length)
    }
  })
})

describe('exhaustive coverage — clinically coherent data', () => {
  /** A mammography, body site "thorax", was ordered for three men and a hundred-year-old. */
  it('never orders a mammography for a male patient', async () => {
    const males = new Set(cohort.filter((p) => p.gender === 'male').map((p) => p.id))
    expect(males.size).toBeGreaterThan(0)
    const imaging = await repos.imagingOrders.listActive()
    expect(imaging.filter((o) => o.modality === 'mammography' && males.has(o.patientId))).toHaveLength(0)
    // …and it does order one for women, so the modality is still covered.
    expect(imaging.some((o) => o.modality === 'mammography')).toBe(true)
  })

  /**
   * A diagnosis must not land on the active problem list of every adult, or every prevalence the
   * analytics, cohort and OMOP views compute reads 100%.
   *
   * Sabotage: record a condition per visit again and the max share returns to 1.
   */
  it('no diagnosis is active on the whole adult cohort', async () => {
    const conditions = (await repos.conditions.listActive()).filter((c) => c.clinicalStatus === 'active')
    expect(conditions.length).toBeGreaterThan(0)
    const adults = cohort.filter((p) => Number(p.birthDate.slice(0, 4)) <= 2010)

    const byCode = new Map<string, Set<string>>()
    for (const c of conditions) {
      if (!byCode.has(c.code)) byCode.set(c.code, new Set())
      byCode.get(c.code)!.add(c.patientId)
    }
    for (const [code, patients] of byCode) {
      const share = patients.size / adults.length
      expect(share, `${code} is active on ${patients.size}/${adults.length} adults`).toBeLessThan(0.75)
    }
    // The problem list is still populated, and a resolved problem exists for that UI state.
    expect(byCode.size).toBeGreaterThanOrEqual(3)
    const resolved = (await repos.conditions.listActive()).filter((c) => c.clinicalStatus === 'resolved')
    expect(resolved.length).toBeGreaterThan(0)
  })

  /** `i === count - 1` gave every woman a stillbirth: a 50% rate in the reporting packs. */
  it('records exactly one stillbirth in the whole cohort', async () => {
    const pregnancies = await repos.pregnancies.listActive()
    const withStillbirth = pregnancies.filter((p) => (p.stillbirths ?? 0) > 0)
    expect(withStillbirth).toHaveLength(1)

    const deliveries = await repos.deliveries.listActive()
    const stillbirths = deliveries.flatMap((d) =>
      (d.births ?? []).filter((b) => b.outcome !== 'live-birth'),
    )
    expect(stillbirths).toHaveLength(0) // carried in the obstetric history, not as a facility birth
  })

  /** Its labours were opened on visits of another type: the chart offered the open one to resume. */
  it('opens its labours on the encounter a labour has in the app, never on a visit', async () => {
    const deliveries = await repos.deliveries.listActive()
    const onEncounter = deliveries.flatMap((d) =>
      d.encounterId ? [{ ...d, encounterId: d.encounterId }] : [],
    )
    expect(onEncounter.length).toBeGreaterThanOrEqual(2)
    for (const d of onEncounter) {
      const encounter = await repos.encounters.get(d.encounterId)
      expect(encounter, `delivery ${d.id}`).toBeDefined()
      expect(encounter && isVisit(encounter), `delivery ${d.id}`).toBe(false)
    }
    const inLabor = onEncounter.filter((d) => d.status === 'in-labor')
    expect(inLabor.length).toBeGreaterThan(0)
    for (const d of inLabor) {
      const open = await listOpenEncounters(db, repos, d.patientId)
      expect(open.map((e) => e.id)).not.toContain(d.encounterId)
    }
  })

  /**
   * The LMP was derived as `deliveryDate - 80 days`, so historical pregnancies reached term at about
   * eleven weeks and every gestational age, EDD and term computation for them was nonsense.
   *
   * Sabotage: set `lmpDelta = deliveryDelta - 80` again and every one of these fails.
   */
  it('every completed pregnancy reaches a plausible gestational age at delivery', async () => {
    const pregnancies = (await repos.pregnancies.listActive()).filter(
      (p): p is typeof p & { lmp: string; deliveryDate: string } =>
        p.status === 'completed' && p.lmp != null && p.deliveryDate != null,
    )
    expect(pregnancies.length).toBeGreaterThan(0)
    for (const p of pregnancies) {
      const lmp = new Date(p.lmp).getTime()
      const delivery = new Date(p.deliveryDate).getTime()
      const weeks = (delivery - lmp) / (7 * 24 * 3600 * 1000)
      expect(weeks, `pregnancy ${p.id} delivered at ${weeks.toFixed(1)} weeks`).toBeGreaterThanOrEqual(
        20,
      )
      expect(weeks).toBeLessThanOrEqual(45)
    }
  })

  it("dates the hero's first pregnancy from her son's birth, at term, whatever today is", async () => {
    const son = cohort.find((p) => p.family === 'Maïga' && p.given.includes('Ibrahim'))
    expect(son).toBeDefined()
    const pregnancy = (await repos.pregnancies.listActive()).find(
      (p) => p.status === 'completed' && p.deliveryDate === son?.birthDate,
    )
    expect(pregnancy?.lmp).toBe(addDays(son?.birthDate ?? '', -280))
  })

  it('records both a certain and a reconstructed LMP', async () => {
    const pregnancies = await repos.pregnancies.listActive()
    expect(pregnancies.some((p) => p.lmpCertain === true)).toBe(true)
    // Retrospective entry — a reconstruction must never be presented as measured.
    expect(pregnancies.some((p) => p.lmpCertain === false)).toBe(true)
  })

  it('stores no floating-point artefact in a temperature', async () => {
    const temps = (await repos.observations.listActive()).filter(
      (o) => o.conceptCode === 'temperature' && typeof o.value === 'number',
    )
    expect(temps.length).toBeGreaterThan(0)
    for (const t of temps) {
      const v = t.value as number
      expect(v, `temperature ${v} is not a 1-decimal value`).toBe(Math.round(v * 10) / 10)
    }
  })
})

describe('exhaustive coverage — every path it claims to exercise is reachable', () => {
  /**
   * The fitness template was selected on `i % 3 === 2` and its conclusion read
   * `i % 3 === 0 ? 'fit' : i % 3 === 1 ? 'unfit' : …`, so every demo certificate concluded
   * "fit-with-restrictions" and no demo ever showed "fit" or "unfit".
   */
  it('issues all three certificate templates and all three fitness conclusions', async () => {
    const certificates = await repos.certificates.listActive()
    for (const template of ['sick-leave', 'attendance', 'fitness'] as const) {
      expect(
        certificates.some((c) => c.templateId === template),
        `missing certificate template: ${template}`,
      ).toBe(true)
    }
    const conclusions = new Set(
      certificates
        .filter((c) => c.templateId === 'fitness')
        .map((c) => (c.fields as { conclusion?: string }).conclusion),
    )
    expect([...conclusions].sort()).toEqual(['fit', 'fit-with-restrictions', 'unfit'])
    // Drafts AND issued, so both registry states are visible.
    expect(certificates.some((c) => c.status === 'draft')).toBe(true)
    expect(certificates.some((c) => c.status === 'issued')).toBe(true)
  })

  /**
   * `i % 2 === 0 ? 'hta' : 'palu'` sat INSIDE the `i === 0` branch, where `i % 2` is always 0, so the
   * malaria cycle was dead code and `ACT-AM` was never prescribed by this layer. Keying the choice on
   * the PATIENT makes both arms reachable.
   *
   * Sabotage: key it on `i` again and `ACT-AM` disappears.
   */
  it('prescribes both the antihypertensive and the antimalarial cycles', async () => {
    const prescriptions = await repos.prescriptions.listActive()
    const patientsFor = (code: string) =>
      new Set(
        prescriptions.filter((rx) => rx.lines.some((l) => l.code === code)).map((rx) => rx.patientId),
      ).size

    // Counted per PATIENT, and required well above what the showcase alone provides. The showcase has
    // two malaria heroes, so `expect(codes.has('ACT-AM'))` stayed green with this layer's malaria arm
    // completely dead — the oracle looked in the right table and proved nothing ("a
    // guard that finds nothing: suspect WHERE it looks").
    expect(
      patientsFor('AMLO-5'),
      'antihypertensive cycle reaches too few patients',
    ).toBeGreaterThanOrEqual(5)
    expect(patientsFor('ACT-AM'), 'antimalarial cycle reaches too few patients').toBeGreaterThanOrEqual(
      5,
    )
    expect(prescriptions.some((rx) => rx.status === 'cancelled')).toBe(true)
  })

  /**
   * Scoped to THIS layer's appointments by reason. `seedDemoPractitionerAgenda` books future slots of
   * its own, so an unscoped "some booked appointment is in the future" was green with every one of
   * this layer's open slots three months in the past.
   */
  it('books its own open slots in the future, not three months ago', async () => {
    const appointments = await repos.appointments.listActive()
    const now = nowIso()
    const ours = appointments.filter((a) => EXHAUSTIVE_VISIT_REASONS.includes(a.reason ?? ''))
    expect(ours.length).toBeGreaterThan(0)
    const booked = ours.filter((a) => a.status === 'booked')
    expect(booked.length).toBeGreaterThan(0)
    for (const a of booked) {
      expect(
        a.scheduledStart > now,
        `open slot ${a.scheduledStart} is in the past — the agenda has nothing to prepare for`,
      ).toBe(true)
    }
  })
})

describe('exhaustive coverage — the record count is honest', () => {
  it('reports every record it created, newborns included', () => {
    expect(result.details.newborns).toBe(DEMO_SEEDED_NEWBORNS)
    expect(result.added).toBe(DEMO_ACTIVE_AFTER_MERGE + 1)
  })

  it('the merge tombstone is the only inactive record', () => {
    expect(cohort).toHaveLength(DEMO_ACTIVE_AFTER_MERGE)
  })

  /**
   * The seed must not create a user: minting a passwordless, login-less account for the co-signer
   * would be accepted (`ENTITY_WRITE_PERMISSION.User` is null) and replicate to every workstation.
   */
  it('creates no user account of its own', async () => {
    const users = await repos.users.listActive()
    expect(users.map((u) => u.id).sort()).toEqual(['user-2'])
  })

  it('signs reports across all three slices, one original per consultation', async () => {
    const reports = await listFinalReports(db, repos)
    const originals = reports.filter((r) => !r.supersedes)
    expect(new Set(originals.map((r) => r.encounterId)).size).toBe(originals.length)
    expect(reports.some((r) => r.coSignature != null)).toBe(true)
    expect(reports.some((r) => r.supersedes != null)).toBe(true)
    expect(result.details.reports).toBe(18)
  })
})
