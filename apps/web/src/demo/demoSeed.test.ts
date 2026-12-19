/**
 * This suite writes SEALED, under a session DEK, and reads through `repos.patients.listActive()`
 * rather than raw rows: `adminNotes` (the "DÉMO" marker the reload purge matches) and the fields
 * search indexes are sealed, so a raw read would see `undefined` instead. `.count()` stays raw on
 * purpose — counting rows reads no field.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * This file seeds the demo cohort through the REAL path, writing SEALED: every record goes
 * through a real AES-GCM. CPU contention under the parallel load of the full suite can push a seed
 * well past the default per-test timeout, while the file alone stays fast — a failure mode the
 * default would not catch reliably. Hence a generous file-level budget (PBKDF2 + AES under shared
 * CPU).
 */
vi.setConfig({ testTimeout: 240_000 })
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { PatientIndex } from '@/repo/patientIndex'
import { adoptDemoCohortIfPresent, seedDemoData } from './demoSeed'
import { listPatientInvoices } from '@/repo/billing'
import {
  DEMO_BACKGROUND_PATIENTS,
  DEMO_MARKER,
  DEMO_PATIENTS,
  DEMO_SEEDED_NEWBORNS,
  DEMO_SEEDED_PATIENTS,
  DEMO_SEEDED_RECORDS,
  DEMO_SEED_VERSION,
  bulkPatientSeed,
} from '@kenelafia/domain/demoData'
import { isValidReadableId, SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { WriteContext } from '@/repo/repository'
import { ENTITY_KIND_MODULE, resolveModuleFlags } from '@kenelafia/api-contract'
import { addCalendarDays, nowIso, recordedCalendarDay, todayLocalIso } from '@/core/clock'
import { LABOR_ENCOUNTER_TYPE } from '@/repo/clinical'
import { loadSite } from '@/app/runtime'
import { encounterTypeLabel } from '@/clinical/catalog'
import { resolveSchedule } from '@/clinical/schedule'
import { listPatientCurrentPrescriptions } from '@/repo/prescriptions'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
let repos: Repositories
let kp: SessionKeyProvider
let index: PatientIndex

const physician: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}
const admin: WriteContext = { ...physician, role: 'ItAdmin' }

beforeEach(async () => {
  dbName = `kenelafia-demo-test-${dbCounter++}`
  db = openDb(dbName)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: physician.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: physician.userId,
    // As the demo facility: every module, so that every surface is played.
    moduleFlags: { pharmacy: true, imaging: true, analytics: true, research: true },
  }
  await db.singletons.put(site)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  index = new PatientIndex()
  index.replaceAll([]) // opens the index (as an unlocked session would)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('Demo data — patient records (step 0.7)', () => {
  it('loads the whole cohort at the consultation practice, and writes nothing in the pharmacy or imaging', async () => {
    // What a facility runs when its config names no module: no pharmacy, no imaging.
    const flags = resolveModuleFlags({})
    expect(flags.pharmacy).toBe(false)
    expect(flags.imaging).toBe(false)
    const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton
    await db.singletons.put({ ...site, moduleFlags: undefined })

    const result = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })

    expect(result.added).toBe(DEMO_SEEDED_RECORDS)
    expect(result.missingModules).toEqual([])
    // The server parks a change whose module is off: the bench must not write one.
    const written = new Set((await db.changeLog.toArray()).map((c) => c.entityType))
    const off = [...written].filter((kind) => {
      const module = ENTITY_KIND_MODULE[kind]
      return module !== null && !flags[module]
    })
    expect(off).toEqual([])
    expect(result.details.stockItems).toBe(0)
    expect(written).toContain('Prescription')
  })

  it('loads nothing at a facility that runs the chart alone, and names what it lacks', async () => {
    const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton
    await db.singletons.put({
      ...site,
      moduleEntitlements: 'explicit',
      moduleFlags: { record: true },
    })

    const result = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })

    expect(result.added).toBe(0)
    expect(result.alreadyPresent).toBe(false)
    expect(result.missingModules).toEqual(['agenda', 'prescription', 'reports', 'billing'])
    expect(await db.changeLog.count()).toBe(0)
    expect(await db.singletons.get(SINGLETON.demoSeed)).toBeUndefined()
  })

  it('writes every module at a facility that runs them all, as the demo facility does', async () => {
    const result = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })

    expect(result.details.stockItems).toBeGreaterThan(0)
    const written = new Set((await db.changeLog.toArray()).map((c) => c.entityType))
    expect(written).toContain('StockItem')
    expect(written).toContain('ImagingOrder')
  })

  it('loads the whole cohort through the real path (valid patient IDs + synthetic marker)', async () => {
    const result = await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })

    // EXACT, not `>=`. `added` counts every record created, newborns included, since the Settings
    // panel repeats this number verbatim (`settings.demoAdded`).
    // The declared curated count must match the roster it describes, or every number below drifts.
    expect(DEMO_PATIENTS.length).toBe(DEMO_SEEDED_PATIENTS)
    expect(result.added).toBe(DEMO_SEEDED_RECORDS)
    expect(result.details.newborns).toBe(DEMO_SEEDED_NEWBORNS)
    expect(result.alreadyPresent).toBe(false)

    // The index must hold the newborns too — it is rebuilt from the DB, not accumulated. Applied
    // record by record, `registerNewborn`'s babies never entered it and were unsearchable.
    expect(index.size).toBe(DEMO_SEEDED_RECORDS)

    // Physician role: the merge is NOT played (patient:merge is administrator-only) → all active.
    // Through the repository: `adminNotes` (the synthetic marker) is sealed, so a raw read would
    // check `undefined === DEMO_MARKER` and never see the marker it is here to assert.
    const rows = await repos.patients.listActive()
    expect(rows).toHaveLength(DEMO_SEEDED_RECORDS)
    for (const p of rows) {
      expect(p.adminNotes).toBe(DEMO_MARKER) // clearly synthetic (§5)
      expect(p.readableId.startsWith('CSK-')).toBe(true)
      expect(isValidReadableId(p.readableId)).toBe(true)
    }
  })

  it('does not write the cohort as a secretary (the server would park it as forbidden_role)', async () => {
    const secretary: WriteContext = { ...physician, role: 'MedicalSecretary' }
    const result = await seedDemoData(db, repos, index, secretary, { proceduralCount: 0 })

    expect(result.added).toBe(0)
    expect(result.alreadyPresent).toBe(false)
    expect(await db.changeLog.count()).toBe(0)
  })

  it('adopts a pulled cohort so a later secretary sign-in does not reseed', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    await db.singletons.delete(SINGLETON.demoSeed)
    const before = await db.changeLog.count()
    const secretary: WriteContext = { ...physician, role: 'MedicalSecretary' }

    expect(await adoptDemoCohortIfPresent(db, index)).toBe(true)
    const adopted = (await db.singletons.get(SINGLETON.demoSeed)) as { version?: number }
    expect(adopted.version).toBe(DEMO_SEED_VERSION)
    const result = await seedDemoData(db, repos, index, secretary, { proceduralCount: 0 })

    expect(result.alreadyPresent).toBe(true)
    expect(result.added).toBe(0)
    expect(await db.changeLog.count()).toBe(before)
  })

  it('adopt stamps the marker version so a stale facility cohort still reloads under an admin', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    const konate = (await repos.patients.listActive()).find((p) => p.family === 'Konaté')!
    await repos.patients.update(konate.id, { adminNotes: 'seed:11 — synthetic' }, physician)
    index.replaceAll(await repos.patients.listActive())
    await db.singletons.delete(SINGLETON.demoSeed)

    expect(await adoptDemoCohortIfPresent(db, index)).toBe(true)
    const adopted = (await db.singletons.get(SINGLETON.demoSeed)) as { version?: number }
    expect(adopted.version).toBe(11)

    const reload = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })
    expect(reload.added).toBe(DEMO_SEEDED_RECORDS)
    const after = (await db.singletons.get(SINGLETON.demoSeed)) as { version?: number }
    expect(after.version).toBe(DEMO_SEED_VERSION)
  })

  it('adopt stamps 0 when the marker cannot be read, so a clinician still reloads', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    const konate = (await repos.patients.listActive()).find((p) => p.family === 'Konaté')!
    await repos.patients.update(konate.id, { adminNotes: '' }, physician)
    index.replaceAll(await repos.patients.listActive())
    await db.singletons.delete(SINGLETON.demoSeed)

    expect(await adoptDemoCohortIfPresent(db, index)).toBe(true)
    const adopted = (await db.singletons.get(SINGLETON.demoSeed)) as { version?: number }
    expect(adopted.version).toBe(0)

    const reload = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })
    expect(reload.added).toBe(DEMO_SEEDED_RECORDS)
  })

  it('is idempotent: clicking again does not duplicate the cohort', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    const second = await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })

    expect(second.added).toBe(0)
    expect(second.alreadyPresent).toBe(true)
    const invoicesAfter = await db.invoices.where('del').equals(0).count()
    const invoicesTwice = (await seedDemoData(db, repos, index, physician, { proceduralCount: 0 }))
      .details.invoices
    expect(invoicesTwice).toBe(0) // nothing re-grafted
    expect(await db.invoices.where('del').equals(0).count()).toBe(invoicesAfter) // no duplicate invoice
  })

  it('skips reseeding when the version marker is current even if the search index is cold', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    index.clear()
    expect(index.size).toBe(0)

    const second = await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    expect(second.alreadyPresent).toBe(true)
    expect(second.added).toBe(0)
    expect(await db.patients.where('del').equals(0).count()).toBe(DEMO_SEEDED_RECORDS)
  })

  it('reloads the cohort when the demo version stored in the database is stale', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    await db.singletons.put({
      key: SINGLETON.demoSeed,
      version: 1,
      loadedAt: nowIso(),
    } satisfies import('@kenelafia/domain/identity').DemoSeedSingleton)

    const reload = await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    expect(reload.alreadyPresent).toBe(false)
    expect(reload.added).toBe(DEMO_SEEDED_RECORDS)
    const stored = (await db.singletons.get(SINGLETON.demoSeed)) as { version?: number }
    expect(stored.version).toBe(DEMO_SEED_VERSION)

    // THE oracle for the purge. EXACT on purpose: `>=` would stay green even if a reload purged
    // nothing and stacked a second cohort on top. Every record created mid-seed — newborns
    // included — must therefore carry the marker the purge reads.
    expect(await db.patients.where('del').equals(0).count()).toBe(DEMO_SEEDED_RECORDS)
  }, 400_000)

  it('seeds a weighted background ANC cohort — counted, each an ANC record, purged not stacked (#283)', async () => {
    const N = DEMO_BACKGROUND_PATIENTS
    const first = await seedDemoData(db, repos, index, physician, { backgroundCohortCount: N })
    // The background cohort is added ON TOP of the curated records (opt-driven, like proceduralCount).
    expect(first.added).toBe(DEMO_SEEDED_RECORDS + N)
    const active = await repos.patients.listActive()
    expect(active).toHaveLength(DEMO_SEEDED_RECORDS + N)

    // These N are uniquely identifiable: only a background patient carries a `-06-15` birth date. Each
    // is a female ANC record with exactly one ongoing pregnancy and a first-visit haemoglobin — proving
    // the draw became real records, not just extra patient rows. `patientId` is a clearKey on both
    // Pregnancy and Observation, so this counts without decrypting.
    const background = active.filter((p) => p.birthDate.endsWith('-06-15'))
    expect(background).toHaveLength(N)
    for (const p of background) {
      expect(p.gender).toBe('female')
      expect(p.adminNotes).toBe(DEMO_MARKER) // clearly synthetic (§5) AND purgeable on reload
      const pregnancies = await db.pregnancies.where('patientId').equals(p.id).count()
      expect(pregnancies).toBe(1)
      // Two observations per first visit: haemoglobin (the drawn axis) + weight.
      const observations = await db.observations.where('[del+patientId]').equals([0, p.id]).count()
      expect(observations).toBe(2)
    }

    // Reload on a stale version: the marker purge must remove the background cohort too, so the
    // count stays put, and — because the draw is deterministic — the SAME cohort returns.
    // Fingerprint by the demographic identity, which does not depend on the fresh row UUIDs.
    await db.singletons.put({
      key: SINGLETON.demoSeed,
      version: 1,
      loadedAt: nowIso(),
    } satisfies import('@kenelafia/domain/identity').DemoSeedSingleton)
    const reload = await seedDemoData(db, repos, index, physician, { backgroundCohortCount: N })
    expect(reload.added).toBe(DEMO_SEEDED_RECORDS + N)
    const after = await repos.patients.listActive()
    expect(after).toHaveLength(DEMO_SEEDED_RECORDS + N) // NOT doubled — the purge saw the background too
    const fingerprint = (rows: typeof after): string[] =>
      rows.map((p) => `${p.family}|${p.given.join(' ')}|${p.birthDate}`).sort()
    expect(fingerprint(after)).toEqual(fingerprint(active)) // deterministic across reload
  }, 400_000)

  /**
   * Reloading must not append to the unguarded surfaces either. `createStockItem` has no dedup of its
   * own: unguarded, each reload added another "lot expiré" shelf row, forever.
   */
  it('a reload does not append to the pharmacy shelf', async () => {
    await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })
    const shelfAfterFirst = await db.stockItems.where('del').equals(0).count()

    await seedDemoData(db, repos, index, admin, { proceduralCount: 0, force: true })

    expect(await db.stockItems.where('del').equals(0).count()).toBe(shelfAfterFirst)
    const labels = (await repos.stockItems.listActive()).map((s) => s.label)
    expect(labels.filter((l) => l.includes('lot expiré'))).toHaveLength(1)
    expect(labels.filter((l) => l.includes('lot proche'))).toHaveLength(1)
    expect(labels.filter((l) => l.includes('stock bas'))).toHaveLength(1)
  }, 400_000)

  it('the near-duplicate pair ("Mariam Diarra") is caught by the deduplication', async () => {
    await seedDemoData(db, repos, index, physician, { proceduralCount: 0 })
    const candidates = index.findDuplicates({
      family: 'Diarra',
      given: ['Mariam'],
      birthDate: '1990-07-22',
    })
    expect(candidates.filter((c) => c.match.level !== null).length).toBeGreaterThanOrEqual(2)
  })
})

describe('Demo data — complete care journey (every feature has an example)', () => {
  it('grafts pregnancies, consultations, vitals, appointments, consent, billing and a merge', async () => {
    const r = await seedDemoData(db, repos, index, admin, { proceduralCount: 0 })
    const dt = r.details

    // Everything is populated — dense showcase + exhaustive multiplier.
    expect(dt.pregnancies).toBeGreaterThan(0)
    expect(dt.encounters).toBeGreaterThan(100)
    expect(dt.observations).toBeGreaterThan(0)
    expect(dt.appointments).toBeGreaterThan(0)
    expect(dt.consents).toBeGreaterThan(0)
    expect(dt.invoices).toBeGreaterThan(0)
    expect(dt.payments).toBeGreaterThan(0)
    expect(dt.merged).toBe(1) // admin → the merge is played
    expect(dt.allergies).toBeGreaterThan(0) // structured allergies
    expect(dt.prescriptions).toBeGreaterThan(0)
    // Six imaging orders per ADULT still in the cohort. The merged Diarra duplicate is NOT one: the
    // coverage layer reads the live active records, so the tombstone gets nothing.
    const adults = (await repos.patients.listActive()).filter(
      (p) => Number(p.birthDate.slice(0, 4)) <= 2010,
    )
    expect(dt.imagingOrders).toBe(adults.length * 6)
    expect(dt.deliveries).toBeGreaterThan(0)
    expect(dt.certificates).toBeGreaterThan(0)
    expect(dt.programEnrollments).toBeGreaterThan(0)
    expect(dt.procedures).toBeGreaterThan(0)
    expect(dt.conditions).toBeGreaterThan(0)
    expect(dt.formResponses).toBeGreaterThan(0)

    // Structured coded data: at least one allergy and one coded history item (RWE cohorts).
    const allergies = await repos.allergies.listActive()
    expect(allergies.some((a) => a.allergenCode === 'PENICILLINE')).toBe(true)
    const observations = await repos.observations.listActive()
    expect(
      observations.some((o) => o.conceptCode === 'atcd-familiaux-codes' && Array.isArray(o.value)),
    ).toBe(true)
    // Coded diagnoses: every active record has at least one diagnosis.
    const diagObs = observations.filter((o) => o.conceptCode.startsWith('diagnostic-'))
    expect(diagObs.length).toBeGreaterThanOrEqual(9)
    // Chronic enrichment: fasting glucose trend + external treatments (local codes only).
    expect(observations.some((o) => o.conceptCode === 'glycemie-jeun')).toBe(true)
    const statements = await repos.medicationStatements.listActive()
    expect(statements.some((s) => s.code === 'METFORMINE-500')).toBe(true)
    expect(statements.some((s) => s.source === 'traditional')).toBe(true)
    // Family narrative (GNU Health Zenon-Betz shape): teacher with insulin + type-1 + household.
    expect(statements.some((s) => s.dci === 'Insuline')).toBe(true)
    expect(
      observations.some((o) => o.conceptCode === 'diagnostic-general' && o.value === 'DIABETE-TYPE-1'),
    ).toBe(true)
    const kante = (await repos.patients.listActive()).find((p) => p.family === 'Kanté')
    expect(kante?.householdId).toBeTruthy()
    expect(kante?.householdHead).toBe(true)
    expect(kante?.housing?.waterAccess).toBe('onsite')
    // OMOP research extract: chronic patients carry a research permit (Eunomia stays off-tree).
    const consentsForOmop = await repos.consents.listActive()
    const researchPermits = consentsForOmop.filter(
      (c) => c.purpose === 'research' && c.decision === 'permit',
    )
    expect(researchPermits.length).toBeGreaterThanOrEqual(5)

    // Vaccinations / tetanus toxoid VAT (demo immunisation schedule).
    expect(observations.some((o) => o.conceptCode === 'vat-dose')).toBe(true)
    expect(observations.some((o) => o.conceptCode === 'statut-vaccinal')).toBe(true)
    // Structured Immunization entity — Maïga PEV doses. The catalogue codes the PRODUCT
    // and carries the rank separately, so the series is `VAC-PENTA` at doses 1..3, not `PENTA-1`.
    const immunizations = await repos.immunizations.listActive()
    expect(immunizations.some((v) => v.vaccineCode === 'VAC-BCG')).toBe(true)
    expect(immunizations.some((v) => v.vaccineCode === 'VAC-PENTA' && v.doseNumber === 3)).toBe(true)
    // The birth dose of oral polio is recorded WITHOUT a rank rather than with a guessed one.
    expect(immunizations.some((v) => v.vaccineCode === 'VAC-VPO' && v.doseNumber === undefined)).toBe(
      true,
    )
    expect(immunizations.some((v) => v.status === 'not-done')).toBe(true)
    expect(immunizations.length).toBeGreaterThanOrEqual(10)

    // Pregnancy: ongoing AND completed.
    const pregnancies = await repos.pregnancies.listActive()
    expect(pregnancies.some((p) => p.status === 'ongoing')).toBe(true)
    expect(pregnancies.some((p) => p.status === 'completed')).toBe(true)

    // Delivery entity: in-labor board + completed (including twins).
    const deliveries = await repos.deliveries.listActive()
    expect(deliveries.some((d) => d.status === 'in-labor')).toBe(true)
    expect(deliveries.some((d) => d.status === 'completed')).toBe(true)
    expect(deliveries.some((d) => (d.births?.length ?? 0) >= 2)).toBe(true)

    // Partogram: open labour has timed measurements (Coulibaly).
    const { listPartogramObservations } = await import('@/repo/partogram')
    const openLabor = deliveries.find((d) => d.status === 'in-labor')!
    expect((await listPartogramObservations(db, repos, openLabor)).length).toBeGreaterThanOrEqual(2)

    // Waitlist: enough rows to exercise the panel and freed-slot proposal.
    const { listWaitingEntries } = await import('@/repo/waitlist')
    expect((await listWaitingEntries(db, repos)).length).toBeGreaterThanOrEqual(3)

    // Reports: drafts left open for the Comptes-rendus queue (not only finals).
    const reports = await repos.reports.listActive()
    expect(reports.some((r) => r.status === 'draft')).toBe(true)
    expect(reports.some((r) => r.status === 'final')).toBe(true)

    // Prescription revise chain (supersedes) — badge on the board.
    // Also at least one open Rx with nothing dispensed (pharmacy queue).
    const { listActivePrescriptions } = await import('@/repo/prescriptions')
    const activeRx = await listActivePrescriptions(db, repos)
    expect(activeRx.some((p) => p.supersedes != null)).toBe(true)
    expect(activeRx.some((p) => p.lines.every((l) => (l.dispensedQuantity ?? 0) === 0))).toBe(true)

    // Cash closing recorded (yesterday) with a justified variance — the écart path, not only a match.
    const closings = await repos.cashClosings.listActive()
    expect(closings.length).toBeGreaterThanOrEqual(1)
    expect(closings.some((c) => (c.varianceReason?.length ?? 0) > 0)).toBe(true)
    expect(closings.some((c) => c.counts.some((line) => line.countedXof !== line.expectedXof))).toBe(
      true,
    )

    // Practitioner leave — agenda hard-block.
    expect((await repos.practitionerUnavailabilities.listActive()).length).toBeGreaterThanOrEqual(1)

    // Accueil worklist — every bucket the badge sums must be non-empty (exercise layer).
    const {
      lostToFollowUpPatients,
      overdueAppointments,
      appointmentsToConfirm,
      overdueImmunizationRecalls,
      outstandingInvoices,
      WORKLIST_CONFIRM_HORIZON_DAYS,
    } = await import('@/repo/worklist')
    const now = nowIso()
    const lost = await lostToFollowUpPatients(db, repos, new Set(), now)
    expect(lost.length).toBeGreaterThan(0)
    expect(lost.filter((row) => row.since > now)).toEqual([])
    expect((await overdueAppointments(db, now, new Set())).length).toBeGreaterThanOrEqual(3)
    const horizon = new Date(now)
    horizon.setDate(horizon.getDate() + WORKLIST_CONFIRM_HORIZON_DAYS)
    expect(
      (await appointmentsToConfirm(db, now, horizon.toISOString(), new Set())).length,
    ).toBeGreaterThanOrEqual(3)
    expect((await outstandingInvoices(db, repos)).length).toBeGreaterThan(0)
    // Doumbia twins (~40 days) carry no PEV doses — the EPI recall bucket must light up.
    const activePatients = await repos.patients.listActive()
    expect(
      (await overdueImmunizationRecalls(db, repos, activePatients, todayLocalIso(), new Set())).length,
    ).toBeGreaterThan(0)

    // Pharmacy alerts the playbook promises: expired, near-expiry, low stock, FEFO second lot.
    // On-hand is DERIVED from the journal — read through `listStockItems`, not the stored counter.
    const { isExpired, isExpiringSoon, isLowStock } = await import('@kenelafia/domain/pharmacy')
    const { listStockItems } = await import('@/repo/pharmacy')
    const shelf = await listStockItems(db, repos)
    const today = todayLocalIso()
    expect(shelf.some((s) => isExpired(s, today))).toBe(true)
    expect(shelf.some((s) => !isExpired(s, today) && isExpiringSoon(s, today))).toBe(true)
    expect(shelf.some((s) => s.label === 'Sérum physiologique (stock bas)' && isLowStock(s))).toBe(true)
    const para = shelf.find((s) => s.label === 'Paracétamol 500 mg')
    expect(para).toBeTruthy()
    const paraMoves = (await repos.stockMovements.listActive()).filter(
      (m) => m.stockItemId === para!.id && m.batchNumber != null,
    )
    expect(new Set(paraMoves.map((m) => m.batchNumber)).size).toBeGreaterThanOrEqual(2)
    // Follow-up slots on the agenda grid.
    expect(
      (await repos.appointments.listActive()).some(
        (a) => a.appointmentType === 'follow-up' && a.status === 'booked',
      ),
    ).toBe(true)

    // Mother–child link (Konaté ↔ Maïga).
    const maiga = (await repos.patients.listActive()).find(
      (p) => p.family === 'Maïga' && p.given[0] === 'Ibrahim',
    )
    const konate = (await repos.patients.listActive()).find(
      (p) => p.family === 'Konaté' && p.given[0] === 'Aïssata',
    )
    expect(maiga?.motherId).toBe(konate?.id)

    // Imaging: all lifecycle statuses present.
    const imaging = await repos.imagingOrders.listActive()
    for (const status of ['requested', 'acquired', 'reported', 'cancelled'] as const) {
      expect(
        imaging.some((o) => o.status === status),
        `missing imaging status: ${status}`,
      ).toBe(true)
    }

    // Consultations: finished, in progress, cancelled.
    const encounters = await repos.encounters.listActive()
    expect(encounters.some((e) => e.status === 'finished')).toBe(true)
    expect(encounters.some((e) => e.status === 'in-progress')).toBe(true)
    expect(encounters.some((e) => e.status === 'cancelled')).toBe(true)
    // One ANC encounter has a frozen gestational age.
    expect(encounters.some((e) => e.gestationalAgeDays != null)).toBe(true)

    // Appointments: every status present.
    const appts = await repos.appointments.listActive()
    for (const status of ['booked', 'checked-in', 'completed', 'cancelled', 'no-show'] as const) {
      expect(
        appts.some((a) => a.status === status),
        `missing appointment status: ${status}`,
      ).toBe(true)
    }

    // Research consent: granted AND denied.
    const consents = await repos.consents.listActive()
    expect(consents.some((c) => c.purpose === 'research' && c.decision === 'permit')).toBe(true)
    expect(consents.some((c) => c.purpose === 'research' && c.decision === 'deny')).toBe(true)

    // Billing: tariff grid + issued/voided invoices.
    expect(await db.tariffs.where('del').equals(0).count()).toBeGreaterThan(0)
    const invoices = await repos.invoices.listActive()
    expect(invoices.some((i) => i.status === 'issued')).toBe(true)
    expect(invoices.some((i) => i.status === 'void')).toBe(true)
    expect(invoices.some((i) => i.coverageSnapshot != null)).toBe(true) // coverage snapshot

    // Cash desk: several payment methods + one reversal.
    const payments = await repos.payments.listActive()
    for (const m of ['cash', 'mobile-money', 'insurance-tp', 'waiver'] as const) {
      expect(
        payments.some((p) => p.method === m),
        `missing payment method: ${m}`,
      ).toBe(true)
    }
    expect(payments.some((p) => p.direction === 'reversal')).toBe(true)

    // Fully unpaid invoice (no payments) for Accueil → Facturation.
    const paidInvoiceIds = new Set(payments.map((p) => p.invoiceId))
    expect(invoices.some((i) => i.status === 'issued' && !paidInvoiceIds.has(i.id))).toBe(true)

    // Merge: one record is tombstoned and linked; its invoices surface on the survivor.
    const merged = await db.patients.filter((p) => p.mergedInto != null).toArray()
    expect(merged).toHaveLength(1)
    expect(merged[0].deletedAt).not.toBeNull()
    const survivorInvoices = await listPatientInvoices(db, repos, merged[0].mergedInto!)
    expect(survivorInvoices.length).toBeGreaterThan(0) // the duplicate's invoice follows the merge
  }, 180_000)

  it('names every seeded visit as the product names a visit it starts', async () => {
    await seedDemoData(db, repos, index, admin, {
      skipPatientMerge: true,
      backgroundCohortCount: DEMO_BACKGROUND_PATIENTS,
    })
    const schedule = resolveSchedule(await loadSite(db))
    const misnamed = new Set<string>()
    for (const e of await repos.encounters.listActive()) {
      const code = e.type.coding?.[0]?.code ?? ''
      const expected =
        code === LABOR_ENCOUNTER_TYPE.code
          ? LABOR_ENCOUNTER_TYPE.label
          : encounterTypeLabel(code, schedule)
      if (e.type.text !== expected) misnamed.add(`${code}: ${e.type.text} ≠ ${expected}`)
    }
    expect([...misnamed]).toEqual([])
  }, 180_000)

  it('gives an adult one height: a grown woman does not shrink 4 cm between two visits', async () => {
    await seedDemoData(db, repos, index, admin, {
      skipPatientMerge: true,
      backgroundCohortCount: DEMO_BACKGROUND_PATIENTS,
    })
    const today = todayLocalIso()
    const adults = new Map(
      (await repos.patients.listActive())
        .filter((p) => p.birthDate <= addCalendarDays(today, -20 * 365))
        .map((p) => [p.id, p]),
    )
    const heights = new Map<string, Set<number>>()
    for (const o of await repos.observations.listActive()) {
      if (o.conceptCode !== 'taille' || !adults.has(o.patientId) || typeof o.value !== 'number') continue
      heights.set(o.patientId, (heights.get(o.patientId) ?? new Set()).add(o.value))
    }
    expect(heights.size).toBeGreaterThan(0)
    const moving = [...heights]
      .filter(([, values]) => values.size > 1)
      .map(([id, values]) => `${adults.get(id)?.family} ${[...values].join('/')}`)
    expect(moving).toEqual([])
  }, 180_000)

  it('reads like a practice on the day it opens: no visit left open or dated ahead, no course current months on', async () => {
    await seedDemoData(db, repos, index, admin, {
      skipPatientMerge: true,
      backgroundCohortCount: DEMO_BACKGROUND_PATIENTS,
    })
    const today = todayLocalIso()
    const encounters = await repos.encounters.listActive()
    const day = (iso: string) => recordedCalendarDay(iso)
    // Every chart opens on « Consultation en cours » when a visit stays open; only a labour runs on
    // across days, on the birth-room board.
    const leftOpen = encounters.filter(
      (e) =>
        e.status === 'in-progress' &&
        day(e.periodStart) < today &&
        !e.type.coding?.some((c) => c.code === LABOR_ENCOUNTER_TYPE.code),
    )
    expect(leftOpen.map((e) => `${e.type.text} ${day(e.periodStart)}`)).toEqual([])
    const ahead = encounters.filter((e) => day(e.periodStart) > today)
    expect(ahead.map((e) => `${e.type.text} ${day(e.periodStart)}`)).toEqual([])

    // A three-day antimalarial written in the summer is not a current treatment in winter: past a
    // month, only a treatment for life (blood pressure, diabetes) is still current.
    const monthAgo = addCalendarDays(today, -30)
    const stillCurrent: string[] = []
    for (const patient of await repos.patients.listActive()) {
      for (const rx of await listPatientCurrentPrescriptions(db, repos, patient.id)) {
        if (day(rx.prescribedAt) < monthAgo) stillCurrent.push(...rx.lines.map((l) => l.label))
      }
    }
    const forLife = /^(Amlodipine|Metformine)/
    expect(stillCurrent.filter((label) => !forLife.test(label))).toEqual([])

    // The desk asks to call back a woman not seen for two months, not one seen a fortnight ago.
    const { lostToFollowUpPatients } = await import('@/repo/worklist')
    const { listEncounters } = await import('@/repo/clinical')
    const lost = await lostToFollowUpPatients(db, repos, new Set(), nowIso())
    expect(lost.length).toBeGreaterThan(0)
    const seenSince: string[] = []
    for (const row of lost) {
      const last = (await listEncounters(db, repos, row.patientId))
        .map((e) => day(e.periodStart))
        .sort()
        .at(-1)
      if (last && last > addCalendarDays(today, -60)) seenSince.push(last)
    }
    expect(seenSince).toEqual([])
  })
})

describe('Demo data — optional volume (procedural)', () => {
  it('proceduralCount adds bulk records without breaking idempotence', async () => {
    const N = 5
    const r = await seedDemoData(db, repos, index, admin, { proceduralCount: N })
    // Curated seeds + newborns + procedural records, EXACTLY.
    expect(r.added).toBe(DEMO_SEEDED_RECORDS + N)
    // …minus the Diarra tombstone: admin holds `patient:merge`, so the merge is played.
    expect(await db.patients.where('del').equals(0).count()).toBe(DEMO_SEEDED_RECORDS + N - 1)
    expect(r.details.encounters).toBeGreaterThan(N * 10)

    const again = await seedDemoData(db, repos, index, admin, { proceduralCount: N })
    expect(again.added).toBe(0)
  }, 180_000)

  it('each procedural record: average ≥ 12 planned visits', async () => {
    const { planLifeStory, plannedVisitCount } = await import('./demoLifeStories')
    const { bulkPatientSeed } = await import('@kenelafia/domain/demoData')
    let total = 0
    for (let i = 0; i < 20; i++) {
      total += plannedVisitCount(planLifeStory(i, bulkPatientSeed(i)))
    }
    expect(total / 20).toBeGreaterThanOrEqual(12)
  })
})

describe('Demo data — bulkPatientSeed (deterministic)', () => {
  it('bulkPatientSeed is PURE/deterministic (same index → same record)', () => {
    expect(bulkPatientSeed(5)).toEqual(bulkPatientSeed(5))
    expect(bulkPatientSeed(0)).not.toEqual(bulkPatientSeed(1))
    expect(bulkPatientSeed(3).family).toBeTruthy()
  })
})
