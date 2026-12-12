import type { KenelafiaDB } from '@/repo/db/schema'
import type { ReadGuard } from '@/auth/readGuard'
import type { Repositories } from './repositories'
import { assertPermissionForContext, type PersonRights } from '@kenelafia/api-contract'
import { deriveEventDateShiftDays, pseudonymize } from '@/core/keyvault'
import { matchesCohort, type CohortCriteria } from '@/reports/cohort'
import {
  buildCdmExport,
  type CdmSourceMeta,
  type DatePolicy,
  type OmopConditionInput,
  type OmopProcedureInput,
  type OmopSubjectInput,
  type OmopVisitInput,
} from '@kenelafia/omop-cdm/build'
import type { Procedure } from '@kenelafia/domain/entities'
import { cdmExportToCsvFiles, type CdmCsvFile } from '@kenelafia/omop-cdm/csv'
import {
  assertCdmConformant,
  checkCdmConformance,
  type ConformanceViolation,
} from '@kenelafia/omop-cdm/conformance'
import { buildCdmManifest, cdmExportToArchive, type CdmArchive } from '@kenelafia/omop-cdm/archive'
import {
  computeCodingCoverage,
  coveragePercent,
  type CodingCoverage,
} from '@kenelafia/omop-cdm/codingCoverage'
import { assertRealDatesExportAllowed } from '@/omop/datePolicy'
import {
  allergyEventDate,
  projectAllergyFacts,
  projectClinicalFacts,
  projectUncodedTermFacts,
} from '@/omop/clinicalFacts'
import { prescriptionEventDates, projectDrugFacts } from '@/omop/drugFacts'
import { immunizationEventDates, projectImmunizationFacts } from '@/omop/immunizationFacts'
import { deliveryEventDates, projectDeliveryFacts } from '@/omop/deliveryFacts'
import { conditionEventDates, projectConditionFacts } from '@/omop/conditionFacts'
import { projectPregnancyFacts } from '@/omop/pregnancyFacts'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import { diagnosisIcd10 } from '@/clinical/registry'
import { logAccess, type AccessActor } from './accessLog'
import {
  exportableClinicalObservationsForResearch,
  exportableDiagnosisObservations,
  exportableEncountersForResearch,
  loadPatientBundles,
  projectCohortSubject,
  type PatientBundle,
} from './researchData'
import { CohortTooSmallError, VaultLockedError } from './researchExport'
import { DEFAULT_K } from '@/reports/researchExport'
import {
  assertResearchExportGovernance,
  researchExportAuditReason,
  type ResearchExportGovernance,
} from '@kenelafia/domain/researchWarehouse'

/**
 * OMOP CDM 5.4 export (Data/Research module): person + observation_period + cdm_source,
 * condition_occurrence (behind the `mayDiscloseDiagnosisCodes` barrier), visit_occurrence,
 * measurement + observation, then a conformance-checked ZIP archive under the real-date policy.
 */

export interface OmopExportContext extends PersonRights {
  actor: AccessActor
  pseudonymKey?: CryptoKey
}

export interface OmopExportResult {
  files: CdmCsvFile[]
  archive: CdmArchive
  persons: number
  tableCounts: Record<string, number>
  policy: DatePolicy
  violations: ConformanceViolation[]
  diagnosisCodesWithheld: number
  /** Standard-vocabulary coverage of the coded tables (mappability proxy — see `codingCoverage.ts`). */
  codingCoverage: CodingCoverage
  studyId?: string
  protocolRef: string
}

function collectEventDates(b: PatientBundle): string[] {
  const out: string[] = []
  for (const e of exportableEncountersForResearch(b.encounters, b.deliveries)) {
    out.push(e.periodStart.slice(0, 10))
    if (e.periodEnd) out.push(e.periodEnd.slice(0, 10))
  }
  for (const o of exportableClinicalObservationsForResearch(b.observations, b.deliveries)) {
    if (o.effectiveDateTime) out.push(o.effectiveDateTime.slice(0, 10))
  }
  for (const p of b.pregnancies) {
    if (p.lmp) out.push(p.lmp.slice(0, 10))
    if (p.deliveryDate) out.push(p.deliveryDate.slice(0, 10))
  }
  // Allergies projected as OMOP observations: their event date (onset or capture) must enter the
  // observation period, like any other dated patient data — same date resolution as the projection
  // (SSOT `allergyEventDate`), so no period / fact divergence.
  for (const a of b.allergies) {
    if (a.verificationStatus === 'refuted') continue
    out.push(allergyEventDate(a))
  }
  // Same for prescriptions: a dated exposure outside the period would fail conformance.
  out.push(...prescriptionEventDates(b.prescriptions))
  // Administered vaccines are dated exposures too.
  out.push(...immunizationEventDates(b.immunizations))
  // And the same for performed acts — SSOT date shared with `projectProcedureFacts` below, so the
  // period and the fact can never disagree.
  out.push(...b.procedures.map(procedureEventDate))
  // Completed maternal deliveries — same period/fact date contract.
  out.push(...deliveryEventDates(b.deliveries))
  // Diagnoses leave under their local code whatever the barrier says, so all widen the period: the
  // coded ones recorded at a visit and the curated problem list.
  for (const o of exportableDiagnosisObservations(b.observations)) {
    out.push(o.effectiveDateTime.slice(0, 10))
  }
  out.push(...conditionEventDates(b.conditions))
  return out
}

/** SSOT event date of an act (day precision), shared by the period and the projection. */
function procedureEventDate(p: Procedure): string {
  return p.performedAt.slice(0, 10)
}

/**
 * Performed acts → OMOP procedure inputs. Every `Procedure` is a performed act (`completed`), which
 * is what `procedure_occurrence` means.
 *
 * Only code, family and date leave. `label` is redundant with the code, and `outcome`/`notes` are
 * clinician free text, therefore potential PHI (§5) — same exclusion as prescription posology.
 */
function projectProcedureFacts(procedures: readonly Procedure[]): OmopProcedureInput[] {
  return procedures.map((p) => ({
    startDate: procedureEventDate(p),
    localCode: p.code,
    category: p.category,
    encounterId: p.encounterId,
  }))
}

/** Patient OMOP visits — every one ambulatory (9202). */
async function collectVisits(
  b: PatientBundle,
  policy: DatePolicy,
  pseudonymKey: CryptoKey,
): Promise<OmopVisitInput[]> {
  const deidentified = policy !== 'real'
  return Promise.all(
    exportableEncountersForResearch(b.encounters, b.deliveries).map(async (e) => ({
      // `encounterId` stays real: it's the internal join key by which conditions, measurements
      // and drugs find their visit again. Only `sourceValue` leaves.
      encounterId: e.id,
      // `sourceValue` is pseudonymized with the same HMAC key as the patient id: a cleartext
      // encounter UUID here would be a direct join key back to the source database, defeating
      // de-identification.
      sourceValue: deidentified ? await pseudonymize(pseudonymKey, e.id) : e.id,
      startDate: e.periodStart.slice(0, 10),
      endDate: e.periodEnd?.slice(0, 10),
    })),
  )
}

function collectConditions(
  b: PatientBundle,
  disclose: boolean,
): { conditions: OmopConditionInput[]; withheld: number } {
  const conditions: OmopConditionInput[] = []
  let withheld = 0
  for (const o of exportableDiagnosisObservations(b.observations)) {
    const local = o.value as string
    // The local code always leaves; the operator's ICD-10 code joins it only past the barrier.
    const icd10 = diagnosisIcd10(o.conceptCode, local)
    if (icd10 && !disclose) withheld += 1
    conditions.push({
      startDate: o.effectiveDateTime.slice(0, 10),
      ...(icd10 && disclose ? { icd10 } : {}),
      localCode: local,
      encounterId: o.encounterId,
    })
  }
  // Curated problem list — comorbidities / chronic problems never coded as a visit
  // diagnosis. Same disclosure barrier; may coexist with an observation-derived row for the same
  // diagnosis (different clinical acts, not deduped here).
  const curated = projectConditionFacts(b.conditions, disclose)
  conditions.push(...curated.conditions)
  withheld += curated.withheld
  return { conditions, withheld }
}

export async function exportOmopCdm(
  db: KenelafiaDB,
  repos: Repositories,
  criteria: CohortCriteria,
  ctx: OmopExportContext,
  opts: ResearchExportGovernance & {
    policy?: DatePolicy
    now?: Date
    studyId?: string
    sourceMeta?: Partial<Omit<CdmSourceMeta, 'sourceReleaseDate' | 'cdmReleaseDate'>>
    readGuard?: ReadGuard
    /**
     * Minimum number of distinct people the export must cover. Defaults to `DEFAULT_K`;
     * overridable upwards for a stricter study — lowering it is a re-identification decision and
     * should be stated in the study protocol.
     */
    minCohortSize?: number
  },
): Promise<OmopExportResult> {
  assertPermissionForContext(ctx, 'research:export')
  if (!ctx.pseudonymKey) throw new VaultLockedError()
  const protocolRef = assertResearchExportGovernance(opts)

  const policy: DatePolicy = opts.policy ?? 'deidentified'
  if (policy === 'real') assertRealDatesExportAllowed(ctx)

  const at = opts.now ?? new Date()
  const day = at.toISOString().slice(0, 10)
  const disclose = mayDiscloseDiagnosisCodes()

  const bundles = await loadPatientBundles(db, repos, opts.readGuard)
  const subjects: OmopSubjectInput[] = []
  let diagnosisCodesWithheld = 0
  for (const b of bundles) {
    const subject = projectCohortSubject(b, at, opts.studyId)
    if (!subject.researchEligible) continue
    if (!matchesCohort(subject, criteria)) continue
    const shiftDays =
      policy === 'deidentified' ? -(await deriveEventDateShiftDays(ctx.pseudonymKey, b.patient.id)) : 0
    const { conditions, withheld } = collectConditions(b, disclose)
    diagnosisCodesWithheld += withheld
    subjects.push({
      pseudonym: await pseudonymize(ctx.pseudonymKey, b.patient.id),
      gender: b.patient.gender,
      birthDate: b.patient.birthDate,
      eventDates: collectEventDates(b),
      shiftDays,
      visits: await collectVisits(b, policy, ctx.pseudonymKey),
      conditions,
      facts: [
        ...projectClinicalFacts(exportableClinicalObservationsForResearch(b.observations, b.deliveries)),
        ...projectAllergyFacts(b.allergies),
        ...projectPregnancyFacts(b.pregnancies),
        // A terminologist-resolved free-text diagnosis becomes a fact on its assigned code, gated on
        // the same exportable-observation set as the clinical facts so a corrected/retracted
        // source diagnosis never double-counts and every fact stays in period.
        ...projectUncodedTermFacts(
          b.uncodedTerms,
          new Set(
            exportableClinicalObservationsForResearch(b.observations, b.deliveries).map((o) => o.id),
          ),
        ),
      ],
      drugs: [...projectDrugFacts(b.prescriptions), ...projectImmunizationFacts(b.immunizations)],
      procedures: [...projectProcedureFacts(b.procedures), ...projectDeliveryFacts(b.deliveries)],
    })
  }

  /**
   * Refuses, rather than merely warns, when the cohort is too small: at n = 1 an exact birth year,
   * a sex and a dated care trajectory can identify someone to anyone who knows the district, no
   * key required. This is a floor, not full k-anonymity — the export still carries an exact birth
   * year and isn't generalised across quasi-identifier classes.
   */
  // An empty cohort is not a small one: it discloses nobody, and is the correct answer when the
  // criteria match no one or no one consented. Refusing it would turn "strict opt-in worked" into
  // an error the operator learns to bypass.
  const minCohort = opts.minCohortSize ?? DEFAULT_K
  if (subjects.length > 0 && subjects.length < minCohort) {
    throw new CohortTooSmallError(subjects.length, minCohort)
  }

  const meta: CdmSourceMeta = {
    ...opts.sourceMeta,
    sourceReleaseDate: day,
    cdmReleaseDate: day,
  }
  const cdm = buildCdmExport(subjects, meta, policy)
  const violations = checkCdmConformance(cdm)
  assertCdmConformant(cdm)
  const codingCoverage = computeCodingCoverage(cdm)
  const files = cdmExportToCsvFiles(cdm)
  const tableCounts = {
    cdm_source: cdm.cdm_source.length,
    person: cdm.person.length,
    observation_period: cdm.observation_period.length,
    visit_occurrence: cdm.visit_occurrence.length,
    condition_occurrence: cdm.condition_occurrence.length,
    measurement: cdm.measurement.length,
    observation: cdm.observation.length,
    drug_exposure: cdm.drug_exposure.length,
    procedure_occurrence: cdm.procedure_occurrence.length,
  }
  const manifest = buildCdmManifest({
    exportedAt: at.toISOString(),
    datePolicy: policy,
    tableCounts,
    studyId: opts.studyId,
    violations: violations.length,
    codingCoverage,
    files,
  })
  const archive = cdmExportToArchive(files, manifest, `kenelafia-omop-cdm-${day}`)

  await logAccess(
    db,
    {
      actor: ctx.actor,
      action: 'export',
      targetType: 'research-omop-cdm',
      targetLabel: `person=${cdm.person.length}, visits=${cdm.visit_occurrence.length}, conditions=${cdm.condition_occurrence.length}, measurements=${cdm.measurement.length}, observations=${cdm.observation.length}, dx_retenus=${diagnosisCodesWithheld}, mapped=${coveragePercent(codingCoverage.overall.ratio) ?? '—'}%, policy=${policy}`,
      reason: researchExportAuditReason(protocolRef, opts.studyId),
    },
    repos.keyProvider,
  )

  return {
    files,
    archive,
    persons: cdm.person.length,
    tableCounts,
    policy,
    violations,
    diagnosisCodesWithheld,
    codingCoverage,
    studyId: opts.studyId,
    protocolRef,
  }
}
