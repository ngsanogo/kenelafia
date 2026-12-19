import type { KenelafiaDB } from '@/repo/db/schema'
import { derivationProvenance } from '@/clinical/derivation'
import { BMI_EXPRESSION } from '@/clinical/derivationExpressions'
import type { Repositories } from '@/repo/repositories'
import type { PatientIndex } from '@/repo/patientIndex'
import type { WriteContext } from '@/repo/repository'
import type {
  Encounter,
  InvoiceLine,
  ObservationValue,
  Patient,
  Pregnancy,
} from '@kenelafia/domain/entities'
import {
  DEMO_MARKER,
  DEMO_PATIENTS,
  DEMO_SEED_VERSION,
  bulkPatientSeed,
  demoSeedVersionFromNotes,
  isSeededDemoPatient,
} from '@kenelafia/domain/demoData'
import { seedShowcaseTen } from './demoShowcaseTen'
import type { DemoSeedDetails, DemoShowcaseTenDeps } from './demoSeedContract'
import { demoMay } from './demoPermission'
// v8 exhaustive coverage is intentionally NOT a static import: it is an optional layer the
// orchestrator loads after the showcase spine (`demoSeedContract` boundary).
import { seedDemoPractitionerAgenda } from './demoPractitionerAgenda'
import { seedDemoAttachments } from './demoAttachments'
import { seedDemoReports } from './demoReports'
import {
  seedDemoPharmacyStock,
  type DemoClinicalCounters,
  type DemoPharmacyStock,
} from './demoClinicalPaths'
import {
  CPN_DAYS_FROM_LMP,
  cpnVitalsForRank,
  mgVitalsForVisit,
  paluVitalsForVisit,
  pediatricVitalsForVisit,
  spacedVisitDeltas,
  type CpnVitalProfile,
} from './demoLongitudinal'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { can, permissionsOfModulesOff, resolveModuleFlags, type ModuleId } from '@kenelafia/api-contract'
import { addDays } from '@/clinical/obstetric'
import { nowIso } from '@/core/clock'
import { LABOR_ENCOUNTER_TYPE, finishEncounter, saveObservation, startEncounter } from '@/repo/clinical'
import { loadSite } from '@/app/runtime'
import { encounterTypeLabel } from '@/clinical/catalog'
import { resolveSchedule } from '@/clinical/schedule'
import type { VisitScheduleEntry } from '@/clinical/types'
import { openPregnancy } from '@/repo/pregnancy'
import { DEMO_BACKGROUND_SEED, generateBackgroundCohort } from './weightedCohort'
import { createAppointment, updateAppointmentStatus } from '@/repo/appointments'
import { recordConsent } from '@/repo/consent'
import { AllergyAlreadyActiveError, recordAllergy } from '@/repo/allergies'
import { createInvoice, recordPayment, seedDefaultTariffs } from '@/repo/billing'

/**
 * EXHAUSTIVE DEMO dataset (test tool, the health-data rules — 100% synthetic). Goal: every app feature has
 * several clickable examples (≥6 per applicable patient where it makes sense), with no manual entry.
 *
 * Everything goes through the REAL path (atomic repositories, RBAC, journal, index) — demo is
 * therefore representative of real use. Covers identity, ANC, Rx, pharmacy, imaging, delivery,
 * certificates, programs, procedures, conditions, forms, reports
 * (cosign/amend), attachments, agenda, research consents, and all cash-desk variants.
 *
 * IDEMPOTENT: if cohort already exists (1st record detected by exact dedup), nothing is created.
 * ⚠️ Remove (or leave disabled) before any production deployment.
 */
/** The modules the cohort's stories write in at every step: the consultation practice's. */
export const DEMO_COHORT_MODULES: readonly ModuleId[] = [
  'record',
  'agenda',
  'prescription',
  'reports',
  'billing',
]

export interface DemoSeedResult {
  /**
   * Number of PATIENT RECORDS created (0 if cohort was already present).
   *
   * Counts EVERY record, including the newborns `registerNewborn` creates mid-seed, since the
   * Settings panel repeats this number verbatim.
   */
  added: number
  /** True if demo cohort already existed (nothing was created). */
  alreadyPresent: boolean
  /**
   * The modules of {@link DEMO_COHORT_MODULES} the facility does not run. Not empty: the cohort was
   * not loaded, and nothing was written.
   */
  missingModules: ModuleId[]
  /** Detail of what was grafted onto records (0 if already present). */
  details: DemoSeedDetails
}

const EMPTY_DETAILS: DemoSeedDetails = {
  pregnancies: 0,
  encounters: 0,
  observations: 0,
  appointments: 0,
  consents: 0,
  invoices: 0,
  payments: 0,
  merged: 0,
  allergies: 0,
  prescriptions: 0,
  stockItems: 0,
  dispenses: 0,
  imagingOrders: 0,
  deliveries: 0,
  certificates: 0,
  programEnrollments: 0,
  procedures: 0,
  conditions: 0,
  formResponses: 0,
  newborns: 0,
  reports: 0,
}

/**
 * An EXISTING second signatory for the co-signature path, or undefined. A report cannot co-sign
 * itself, so the demo needs a second senior account — it must be one that already exists: minting
 * one here would land a login-less, self-authored account in the user table and replicate it to
 * every workstation, since `ENTITY_WRITE_PERMISSION.User` is `null` and nothing would refuse it.
 *
 * The demo bundle provisions the role accounts (`DEMO_ROLE_ACCOUNTS`) before seeding, so this finds a
 * physician there. Where it finds nobody — a bare unit test — the co-signed slice is skipped and
 * `seedDemoReports` says so in its return value.
 */
async function findCosigner(repos: Repositories, ctx: WriteContext): Promise<WriteContext | undefined> {
  const peer = (await repos.users.listActive()).find(
    (u) => u.id !== ctx.userId && can(u.role, 'report:cosign'),
  )
  return peer ? { ...ctx, userId: peer.id, role: peer.role } : undefined
}

/**
 * A demo browser joining a server facility that another browser already seeded: the
 * pulled cohort is the facility's, so this browser records it as present — reseeding it would
 * soft-delete every demo patient on the server and create them again.
 *
 * The version stamped is the one encoded in the pulled rows' {@link DEMO_MARKER}, not the code's
 * current {@link DEMO_SEED_VERSION}: stamping "current" over an older facility cohort would skip
 * the reload and leave `pnpm demo` without the new chronic / family layers.
 */
export async function adoptDemoCohortIfPresent(db: KenelafiaDB, index: PatientIndex): Promise<boolean> {
  const first = DEMO_PATIENTS[0]
  const hit = index
    .findDuplicates({ family: first.family, given: first.given, birthDate: first.birthDate })
    .find((candidate) => candidate.match.level === 'exact')
  if (!hit) return false
  // Unreadable notes (decrypt miss) encode as 0, never as the current version: stamping
  // "current" would skip the reload and leave `pnpm demo` on a stale facility cohort.
  const version = demoSeedVersionFromNotes(hit.patient.adminNotes)
  await db.singletons.put({ key: SINGLETON.demoSeed, version, loadedAt: nowIso() })
  return true
}

/**
 * Loads FULL demo (records + care paths). Requires an OPEN index (unlocked session).
 * Record merge runs only if role has `patient:merge` (admin) — otherwise the duplicate pair
 * stays visible as-is (dedup is still demonstrated).
 */
export async function seedDemoData(
  db: KenelafiaDB,
  repos: Repositories,
  index: PatientIndex,
  loader: WriteContext,
  /** Optional procedural records (volume). Default 0 — demo v5 = 10 dense patients. */
  opts: {
    bulkPatients?: number
    proceduralCount?: number
    force?: boolean
    /** Keeps duplicate Diarra dossiers for merge UI testing (demo exhaustive). */
    skipPatientMerge?: boolean
    /**
     * How many weighted-random background ANC patients to seed on top of the curated cohort. Default
     * 0 — only the bootstrap path requests it (`DEMO_BACKGROUND_PATIENTS`), so tests that seed
     * without it keep the exact `DEMO_SEEDED_RECORDS`. Mirrors `proceduralCount`.
     */
    backgroundCohortCount?: number
  } = {},
): Promise<DemoSeedResult> {
  // The cohort is a script that plays every role. It writes as the role of whoever loads it, not
  // with what that account was refused, but never in a module the facility does not run: the
  // server parks such a change. Every surface asks `demoMay`, which reads these revocations.
  const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined
  const modules = resolveModuleFlags(site ?? {})
  const ctx: WriteContext = {
    ...loader,
    permissionOverrides: { grant: [], revoke: permissionsOfModulesOff(modules) },
  }
  const stored = (await db.singletons.get(SINGLETON.demoSeed)) as { version?: number } | undefined
  const versionOk = stored?.version === DEMO_SEED_VERSION

  const first = DEMO_PATIENTS[0]
  const cohortPresent = index
    .findDuplicates({ family: first.family, given: first.given, birthDate: first.birthDate })
    .some((candidate) => candidate.match.level === 'exact')

  // Trust the durable version marker alone: requiring `cohortPresent` in the in-memory index too
  // would re-enter a full seed whenever charts are briefly unreadable right after unlock (no DEK
  // yet, or a decrypt miss), even though IndexedDB already holds the cohort.
  if (versionOk && !opts.force) {
    return { added: 0, alreadyPresent: true, missingModules: [], details: { ...EMPTY_DETAILS } }
  }

  // The cohort writes encounters and observations. A secretary or cashier signing in on a fresh
  // browser must adopt the facility's pulled copy (`adoptDemoCohortIfPresent`), not recreate it:
  // those roles lack `clinical:write`, and the server parks every such push as `forbidden_role`.
  if (!demoMay(ctx, 'clinical:write')) {
    return { added: 0, alreadyPresent: false, missingModules: [], details: { ...EMPTY_DETAILS } }
  }

  // The stories book, prescribe, report and bill at every step: without one of these modules they
  // would be half written. The pharmacy and the imaging are optional: their surfaces are skipped.
  const missingModules = DEMO_COHORT_MODULES.filter((id) => !modules[id])
  if (missingModules.length > 0) {
    return { added: 0, alreadyPresent: false, missingModules, details: { ...EMPTY_DETAILS } }
  }

  // v2+ reload: purge previous demo cohort (adminNotes marker) then rebuild index.
  //
  // HYDRATE THEN FILTER. `adminNotes` carries the seed marker and is SEALED, so a raw Dexie filter
  // would read it as `undefined` and recognize no demo record — purging nothing while every reload
  // stacks another cohort. Same rule for survivors re-injected into the index: raw rows would enter
  // without names, leaving search empty after a demo reload.
  if (cohortPresent && (!versionOk || opts.force)) {
    const active = await repos.patients.listActive()
    for (const row of active.filter((p) => isSeededDemoPatient(p.adminNotes))) {
      await repos.patients.softDelete(row.id, `Rechargement seed v${DEMO_SEED_VERSION}`, ctx)
    }
    index.replaceAll(await repos.patients.listActive())
  }

  // 1) Patient records — via real path (MRN, encryption, journal, in-memory index).
  const p: Patient[] = []
  for (const seed of DEMO_PATIENTS) {
    const saved = await repos.patients.create({ ...seed, adminNotes: DEMO_MARKER }, ctx)
    index.apply(saved)
    p.push(saved)
  }

  const d = { ...EMPTY_DETAILS }
  const today = nowIso().slice(0, 10)
  /** Datetime at `delta` days (negative = past, positive = future), at hour `h`. */
  const at = (delta: number, h = 9): string =>
    `${addDays(today, delta)}T${String(h).padStart(2, '0')}:00:00.000Z`
  /** Date only (YYYY-MM-DD) at `delta` days. */
  const date = (delta: number): string => addDays(today, delta)

  // One height per adult. Several layers of the seed measure the same person, each with its own
  // figure, and a grown woman read at 164 cm in June and 160 cm in August makes the chart look
  // careless. The first height recorded for an adult stays hers; the BMI follows from it.
  const adultHeights = new Map<string, number>()
  const adults = new Map<string, boolean>()
  const adultFrom = addDays(today, -18 * 365)
  async function settleHeight(
    patientId: string,
    obs: Record<string, ObservationValue>,
  ): Promise<Record<string, ObservationValue>> {
    if (typeof obs.taille !== 'number') return obs
    if (!adults.has(patientId)) {
      const birthDate = (await repos.patients.get(patientId))?.birthDate
      adults.set(patientId, birthDate != null && birthDate <= adultFrom)
    }
    if (!adults.get(patientId)) return obs
    const taille = adultHeights.get(patientId) ?? obs.taille
    adultHeights.set(patientId, taille)
    if (taille === obs.taille) return obs
    const settled: Record<string, ObservationValue> = { ...obs, taille }
    if (typeof obs.imc === 'number' && typeof obs.poids === 'number') {
      settled.imc = Math.round((obs.poids / (taille / 100) ** 2) * 10) / 10
    }
    return settled
  }

  // Visit vitals: {conceptCode: value}. saveObservation derives type/unit from dictionary.
  // Returns what was written: an adult's height, and the BMI with it, may differ from `obs`.
  async function vitals(
    enc: Encounter,
    when: string,
    obs: Record<string, ObservationValue>,
    pregnancyId?: string,
  ): Promise<Record<string, ObservationValue>> {
    const written = await settleHeight(enc.patientId, obs)
    for (const [conceptCode, value] of Object.entries(written)) {
      await saveObservation(
        db,
        repos,
        {
          encounterId: enc.id,
          patientId: enc.patientId,
          pregnancyId,
          conceptCode,
          value,
          effectiveDateTime: when,
        },
        ctx,
      )
      d.observations++
    }
    return written
  }

  // The facility's antenatal schedule names each contact (« 2e CPN »), as when a midwife starts one.
  let schedule: VisitScheduleEntry[] | undefined
  /**
   * Starts a visit (gestational age frozen if `lmp` provided) and counts. Named as the product
   * names a visit it starts, so a seeded chart and a new visit read the same.
   */
  async function visit(
    patient: Patient,
    typeCode: string,
    whenDelta: number,
    opts: { pregnancy?: Pregnancy; finish?: boolean } = {},
  ): Promise<Encounter> {
    schedule ??= resolveSchedule(await loadSite(db))
    const typeLabel =
      typeCode === LABOR_ENCOUNTER_TYPE.code
        ? LABOR_ENCOUNTER_TYPE.label
        : encounterTypeLabel(typeCode, schedule)
    const when = at(whenDelta)
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId: patient.id,
        pregnancyId: opts.pregnancy?.id,
        typeCode,
        typeLabel,
        at: when,
        lmp: opts.pregnancy?.lmp,
      },
      ctx,
    )
    d.encounters++
    if (opts.finish) await finishEncounter(db, repos, enc.id, when, ctx)
    return enc
  }

  /** Issues an invoice (patient coverage snapshot) and counts. */
  async function invoice(patient: Patient, lines: InvoiceLine[], encounterId?: string) {
    const inv = await createInvoice(
      db,
      repos,
      { patientId: patient.id, encounterId, lines, coverage: patient.coverage },
      ctx,
    )
    d.invoices++
    return inv
  }

  async function pay(
    invoiceId: string,
    method: Parameters<typeof recordPayment>[2]['method'],
    amountXof: number,
    reference?: string,
  ) {
    const payment = await recordPayment(db, repos, { invoiceId, method, amountXof, reference }, ctx)
    d.payments++
    return payment
  }

  async function appointment(
    patient: Patient,
    programId: string,
    startDelta: number,
    status: 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show',
    encounterId?: string,
  ): Promise<void> {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId: patient.id,
        programId,
        scheduledStart: at(startDelta),
        reason: 'Consultation',
      },
      ctx,
    )
    d.appointments++
    if (status !== 'booked') await updateAppointmentStatus(db, repos, a.id, status, ctx, encounterId)
  }

  async function consent(
    patient: Patient,
    purpose: Parameters<typeof recordConsent>[2]['purpose'],
    decision: Parameters<typeof recordConsent>[2]['decision'],
  ): Promise<void> {
    await recordConsent(db, repos, { patientId: patient.id, purpose, decision }, ctx)
    d.consents++
  }

  /** Records a STRUCTURED allergy and counts — feeds patient safety + RWE cohort. */
  async function allergy(
    patient: Patient,
    allergenCode: string,
    over: Partial<Parameters<typeof recordAllergy>[2]> = {},
  ): Promise<void> {
    try {
      await recordAllergy(db, repos, { patientId: patient.id, allergenCode, ...over }, ctx)
    } catch (e) {
      // Two layers of the demo can give one patient the same allergen; the record keeps one.
      if (e instanceof AllergyAlreadyActiveError) return
      throw e
    }
    d.allergies++
  }

  /** Records coded HISTORY (multi-select) on a visit and counts. */
  async function history(enc: Encounter, conceptCode: string, codes: string[]): Promise<void> {
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: enc.patientId,
        conceptCode,
        value: codes,
        effectiveDateTime: enc.periodStart,
      },
      ctx,
    )
    d.observations++
  }

  /** Records DERIVED BMI (like form engine) on a visit and counts — follow-up curve. */
  async function bmi(enc: Encounter, value: number): Promise<void> {
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: enc.patientId,
        pregnancyId: enc.pregnancyId,
        conceptCode: 'imc',
        value,
        effectiveDateTime: enc.periodStart,
        derived: true,
        // Same stamp the form engine writes — demo data must exercise the real shape, not a
        // privileged one, or the seed stops being a faithful rehearsal of production.
        derivedFrom: derivationProvenance(BMI_EXPRESSION),
      },
      ctx,
    )
    d.observations++
  }

  /**
   * Records a coded DIAGNOSIS on a visit and counts. Feeds problem list, SNIS morbidity,
   * cohort selection and OMOP `condition_occurrence`.
   */
  async function diagnosis(enc: Encounter, conceptCode: string, code: string): Promise<void> {
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: enc.patientId,
        conceptCode,
        value: code,
        effectiveDateTime: enc.periodStart,
      },
      ctx,
    )
    d.observations++
  }

  /** Calendar day offset for CPN `rank` given LMP offset (both relative to today). */
  function cpnDay(lmpDelta: number, rank: 1 | 2 | 3 | 4): number {
    return lmpDelta + CPN_DAYS_FROM_LMP[rank - 1]
  }

  /** Seeds CPN 1..maxRank with coherent longitudinal vitals (FANC-4 spacing from LMP). */
  async function seedCpnSeries(
    patient: Patient,
    preg: Pregnancy,
    lmpDelta: number,
    profile: CpnVitalProfile,
    maxRank: 1 | 2 | 3 | 4,
    opts: { pathologyOverride?: CpnVitalProfile['pathology'] } = {},
  ): Promise<Encounter[]> {
    const out: Encounter[] = []
    const pathology = opts.pathologyOverride ?? profile.pathology
    for (let rank = 1 as 1 | 2 | 3 | 4; rank <= maxRank; rank = (rank + 1) as 1 | 2 | 3 | 4) {
      const day = cpnDay(lmpDelta, rank)
      // A visit after today has not happened: the chart would show it, open, dated next month.
      if (day > 0) break
      const enc = await visit(patient, `CPN${rank}`, day, {
        pregnancy: preg,
        finish: true,
      })
      const obs = await vitals(enc, at(day), cpnVitalsForRank(rank, { ...profile, pathology }), preg.id)
      if (typeof obs.imc === 'number') await bmi(enc, obs.imc)
      out.push(enc)
    }
    return out
  }

  /** General-medicine follow-up with ≥ 3 visits and trending vitals. */
  async function seedMgFollowUp(
    patient: Patient,
    count: number,
    lastDelta: number,
    spanDays: number,
    base: Omit<Parameters<typeof mgVitalsForVisit>[0], 'visitIndex' | 'visitCount'>,
  ): Promise<Encounter[]> {
    const deltas = spacedVisitDeltas(count, lastDelta, spanDays)
    const out: Encounter[] = []
    for (let i = 0; i < deltas.length; i++) {
      const enc = await visit(patient, 'MG', deltas[i], { finish: true })
      await vitals(enc, at(deltas[i]), mgVitalsForVisit({ ...base, visitIndex: i, visitCount: count }))
      out.push(enc)
    }
    return out
  }

  /** Pediatric growth monitoring — spaced visits with rising weight/height. */
  async function seedPedGrowth(
    patient: Patient,
    count: number,
    lastDelta: number,
    spanDays: number,
    base: { poidsStart: number; tailleStart: number; ageMonthsStart: number },
  ): Promise<Encounter[]> {
    const deltas = spacedVisitDeltas(count, lastDelta, spanDays)
    const out: Encounter[] = []
    for (let i = 0; i < deltas.length; i++) {
      const enc = await visit(patient, 'PED', deltas[i], { finish: true })
      await vitals(
        enc,
        at(deltas[i]),
        pediatricVitalsForVisit({ ...base, visitIndex: i, visitCount: count }),
      )
      out.push(enc)
    }
    return out
  }

  /** Paludisme episode — 3 visits, fever resolving (longitudinal temperature). */
  async function seedPaluEpisode(
    patient: Patient,
    lastDelta: number,
    base: { poids: number; taille: number },
  ): Promise<Encounter[]> {
    const deltas = spacedVisitDeltas(3, lastDelta, 14)
    const out: Encounter[] = []
    for (let i = 0; i < 3; i++) {
      const enc = await visit(patient, 'PALU', deltas[i], { finish: true })
      await vitals(enc, at(deltas[i]), paluVitalsForVisit(i, base))
      out.push(enc)
    }
    return out
  }

  const CONSULT_CPN: InvoiceLine = {
    tariffCode: 'CONSULT-CPN',
    label: 'Consultation prénatale (CPN)',
    category: 'consultation',
    unitPriceXof: 1500,
    quantity: 1,
  }
  const CONSULT_GEN: InvoiceLine = {
    tariffCode: 'CONSULT-GEN',
    label: 'Consultation de médecine générale',
    category: 'consultation',
    unitPriceXof: 2000,
    quantity: 1,
  }
  const ECHO: InvoiceLine = {
    tariffCode: 'ACTE-ECHO-OBST',
    label: 'Échographie obstétricale',
    category: 'procedure',
    unitPriceXof: 7500,
    quantity: 1,
  }

  // 2) Site tariff grid (billing).
  await seedDefaultTariffs(db, repos, ctx)

  const clinicalCx: DemoClinicalCounters = {
    prescriptions: 0,
    stockItems: 0,
    dispenses: 0,
  }
  const pharmacyStock: DemoPharmacyStock | null = await seedDemoPharmacyStock(db, repos, ctx, clinicalCx)
  Object.assign(d, clinicalCx)

  const showcaseDeps: DemoShowcaseTenDeps = {
    db,
    repos,
    ctx,
    patients: p,
    counters: d,
    pharmacyStock,
    at,
    date,
    vitals,
    settleHeight,
    visit,
    invoice,
    pay,
    appointment,
    consent,
    allergy,
    history,
    diagnosis,
    bmi,
    seedCpnSeries,
    seedMgFollowUp,
    seedPedGrowth,
    seedPaluEpisode,
    cpnDay,
    lines: { CONSULT_CPN, CONSULT_GEN, ECHO },
    skipPatientMerge: opts.skipPatientMerge,
  }
  await seedShowcaseTen(showcaseDeps)

  // Multiply every surface (≥6× per applicable patient) + fill module gaps (imaging, delivery,
  // certificates, programs, forms…).
  // Dynamic import keeps the exhaustive layer a separate seam: showcase does not
  // pull it, and callers that only need the narrative spine never load it.
  const { EMPTY_EXHAUSTIVE_EXTRAS, seedExhaustiveCoverage } = await import('./demoExhaustiveCoverage')
  const extras = { ...EMPTY_EXHAUSTIVE_EXTRAS }
  const coverage = await seedExhaustiveCoverage(showcaseDeps, extras)
  Object.assign(d, extras)
  d.newborns += coverage.newbornIds.length

  // Synthea-style chronic depth (external treatments, glycaemia trends, problem list) — local
  // codes only; see `demoChronicEnrichment.ts` for why sample FHIR corpora are not shipped.
  const { seedChronicEnrichment } = await import('./demoChronicEnrichment')
  await seedChronicEnrichment(showcaseDeps)

  // Open-EHR demo narratives (GNU Health Zenon-Betz shape, remapped) — no GPL dumps, no
  // anonymised OpenMRS corpora; see `demoFamilyNarrative.ts`.
  const { seedFamilyNarrative } = await import('./demoFamilyNarrative')
  await seedFamilyNarrative(showcaseDeps)

  // Research permits on the chronic cohort so an OMOP export from the demo is not empty.
  // Eunomia stays off-tree (`pnpm eunomia:fetch`); see `demoOmopResearch.ts`.
  const { seedOmopResearchConsents } = await import('./demoOmopResearch')
  await seedOmopResearchConsents(showcaseDeps)

  // Demo signed reports — visible immediately in records. SINGLE owner of the surface:
  // the slices below are disjoint, so no consultation ever carries two unrelated signed reports.
  //
  // Scoped to THIS cohort: a reload soft-deletes the previous cohort's patients but leaves their
  // encounters active, and an unscoped pool would hand every slice an orphan whose patient no longer
  // resolves — producing zero reports on the second load, silently.
  const reportCounts = await seedDemoReports(db, repos, ctx, {
    patientIds: new Set(coverage.cohortIds),
    signed: 12,
    cosigned: 3,
    amended: 3,
    cosigner: await findCosigner(repos, ctx),
  })
  d.reports = reportCounts.signed + reportCounts.cosigned + reportCounts.amended

  // Demo attachments — Documents tab + encounter.
  await seedDemoAttachments(db, repos, ctx)

  // Multi-practitioner agenda — appointments split across doctor, midwife, nurse.
  await seedDemoPractitionerAgenda(db, repos, ctx)

  // Operational surfaces the clinical spine still left empty (partogram, waitlist, CR drafts,
  // unpaid till, cash closing, Rx revise, leave, lost-to-follow-up, Accueil worklist buckets,
  // FEFO / near-expiry / low-stock shelf, open pharmacy queue, follow-up agenda slots) — so every
  // product path is clickable in `pnpm demo` without hand-typing.
  const { seedDemoExerciseSurfaces } = await import('./demoExerciseSurfaces')
  await seedDemoExerciseSurfaces(db, repos, ctx)

  // Optional procedural records (volume / perf tests) — disabled by default in v5.
  const proceduralN = Math.max(0, Math.trunc(opts.proceduralCount ?? opts.bulkPatients ?? 0))
  if (proceduralN > 0) {
    const { planLifeStory } = await import('./demoLifeStories')
    const { seedProceduralLifeStory } = await import('./demoLifeStorySeed')
    type DemoSeedHelpers = import('./demoLifeStorySeed.types').DemoSeedHelpers
    const helpers: DemoSeedHelpers = {
      at,
      date,
      vitals,
      visit,
      invoice,
      pay,
      appointment,
      consent,
      allergy,
      history,
      diagnosis,
      bmi,
    }
    for (let i = 0; i < proceduralN; i++) {
      const bp = await repos.patients.create({ ...bulkPatientSeed(i), adminNotes: DEMO_MARKER }, ctx)
      index.apply(bp)
      const story = planLifeStory(i, bulkPatientSeed(i))
      await seedProceduralLifeStory(db, repos, ctx, bp, story, helpers, d, {
        stock: pharmacyStock,
        cx: d,
      })
    }
  }

  // Weighted-random BACKGROUND ANC cohort — a statistically plausible active file behind the
  // curated cases, so aggregate views (age pyramid, flowsheets, SNIS reports) have realistic volume.
  // Each drawn patient is a lightweight antenatal record: registration + one ongoing pregnancy at the
  // drawn gestational age + a first-visit haemoglobin. Deterministic (fixed seed → same cohort every
  // reload, so the purge/idempotence gate holds); every row carries DEMO_MARKER so a reload purges it.
  const backgroundN = Math.max(0, Math.trunc(opts.backgroundCohortCount ?? 0))
  if (backgroundN > 0) {
    const referenceYear = Number(today.slice(0, 4))
    const cohort = generateBackgroundCohort(DEMO_BACKGROUND_SEED, backgroundN, referenceYear)
    for (let i = 0; i < cohort.length; i++) {
      const spec = cohort[i]
      const patient = await repos.patients.create(
        {
          family: spec.family,
          given: [spec.given],
          gender: 'female',
          // Only the birth YEAR is drawn (apparent-age precision), so the day is nominal and estimated.
          birthDate: `${spec.birthYear}-06-15`,
          birthDatePrecision: 'year',
          birthDateEstimated: true,
          adminNotes: DEMO_MARKER,
        },
        ctx,
      )
      index.apply(patient)
      // Spread the first visits across the last fortnight; the LMP sits `gaWeeks` before that visit, so
      // gestational age AT the first contact equals the drawn value.
      const visitDelta = -(i % 14)
      const lmpDelta = visitDelta - spec.gaWeeksAtFirstCpn * 7
      const pregnancy = await openPregnancy(
        db,
        repos,
        patient.id,
        { lmp: date(lmpDelta), gravida: spec.gravida, para: spec.para },
        ctx,
      )
      d.pregnancies++
      const enc = await visit(patient, 'CPN', visitDelta, {
        pregnancy,
        finish: true,
      })
      await vitals(enc, at(visitDelta), { 'taux-hemoglobine': spec.hbGdl, poids: 60 }, pregnancy.id)
    }
  }

  // The search index is rebuilt from the DB, not accumulated: `index.apply` above only covers the
  // records this function creates directly, so newborns `registerNewborn` produces mid-seed would
  // stay unsearchable otherwise. Rebuilding here also drops the merged Diarra tombstone.
  index.replaceAll(await repos.patients.listActive())

  await db.singletons.put({
    key: SINGLETON.demoSeed,
    version: DEMO_SEED_VERSION,
    loadedAt: nowIso(),
  } satisfies import('@kenelafia/domain/identity').DemoSeedSingleton)

  return {
    added: p.length + proceduralN + backgroundN + d.newborns,
    alreadyPresent: false,
    missingModules: [],
    details: d,
  }
}
