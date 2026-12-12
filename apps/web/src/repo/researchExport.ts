import type { KenelafiaDB } from '@/repo/db/schema'
import type { ReadGuard } from '@/auth/readGuard'
import type { Repositories } from './repositories'
import { assertPermissionForContext, type PersonRights } from '@kenelafia/api-contract'
import { pseudonymize } from '@/core/keyvault'
import { logAccess, type AccessActor } from './accessLog'
import {
  loadPatientBundles,
  projectCohortSubject,
  codedDiagnoses,
  reducePregnancyStatus,
} from './researchData'
import { matchesCohort, type CohortCriteria } from '@/reports/cohort'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import {
  DEFAULT_K,
  kAnonymize,
  toCsv,
  toDeidentifiedFhirBundle,
  toExportRow,
  type DeidBundle,
  type ExportInput,
} from '@/reports/researchExport'
import {
  assertResearchExportGovernance,
  researchExportAuditReason,
  type ResearchExportGovernance,
} from '@kenelafia/domain/researchWarehouse'

/**
 * Pseudonymized cohort export. Enforces, in order: RBAC (`research:export`), a locked-vault
 * refusal (no pseudonymization key ⇒ no stable pseudonym), de-identification with k-anonymity,
 * and an audit log entry. No identifying data may enter the output.
 *
 * Every export carries a protocol / ethics reference and an acknowledgement of forbidden
 * secondary uses, re-checked here fail-closed.
 */

/** Minimal export context (derived from session by the caller). */
export interface ExportContext extends PersonRights {
  actor: AccessActor
  /** Session pseudonymization key (absent ⇒ locked vault ⇒ export denied). */
  pseudonymKey?: CryptoKey
}

export interface ResearchExportResult {
  csv: string
  fhirBundle: DeidBundle
  /** Patients actually included (after k-anonymity). */
  included: number
  /** Patients removed by k-anonymity (quasi-identifier class too small). */
  suppressed: number
  k: number
  minClassSize: number
  /** Count of ICD-10 diagnosis codes withheld on this cohort; `0` if disclosed or none found. */
  diagnosisCodesWithheld: number
  studyId?: string
  /** Protocol / ethics-opinion reference recorded on the export. */
  protocolRef: string
}

export class VaultLockedError extends Error {
  readonly code = 'VAULT_LOCKED'
  constructor() {
    super('Research export impossible: vault locked (pseudonymization key absent).')
    this.name = 'VaultLockedError'
  }
}

/**
 * A cohort too small to be published without singling someone out.
 *
 * Thrown, never warned: the caller is about to write a file that leaves the facility. The counts are
 * safe to surface (they are cardinalities, not people) and the operator needs them to widen the
 * criteria.
 */
export class CohortTooSmallError extends Error {
  readonly code = 'COHORT_TOO_SMALL'
  constructor(
    readonly size: number,
    readonly minimum: number,
  ) {
    super(`Research export refused: cohort holds ${size} people, minimum is ${minimum}.`)
    this.name = 'CohortTooSmallError'
  }
}

export async function exportResearchCohort(
  db: KenelafiaDB,
  repos: Repositories,
  criteria: CohortCriteria,
  ctx: ExportContext,
  opts: ResearchExportGovernance & {
    k?: number
    now?: Date
    studyId?: string
    at?: string
    readGuard?: ReadGuard
  },
): Promise<ResearchExportResult> {
  assertPermissionForContext(ctx, 'research:export')
  if (!ctx.pseudonymKey) throw new VaultLockedError()
  const protocolRef = assertResearchExportGovernance(opts)
  const k = opts.k ?? DEFAULT_K
  const at = opts.now ?? new Date()

  // A diagnosis leaves under its local code, like allergens and history; its ICD-10 code (the
  // operator's coding pack) is withheld until the clinical content pack validates it: disclosing an
  // unvalidated ICD-10 candidate cannot be undone.
  const disclose = mayDiscloseDiagnosisCodes()
  let diagnosisCodesWithheld = 0

  const bundles = await loadPatientBundles(db, repos, opts.readGuard)
  // Clinical criteria AND opt-in research consent, filterable by study.
  const inputs: ExportInput[] = []
  for (const b of bundles) {
    const subject = projectCohortSubject(b, at, opts.studyId)
    if (!subject.researchEligible) continue
    if (!matchesCohort(subject, criteria)) continue
    const dx = codedDiagnoses(b.observations)
    if (!disclose) diagnosisCodesWithheld += dx.filter((d) => d.icd10).length
    inputs.push({
      // Pseudonym REPLACES identity: it is the only patient key that leaves.
      pseudonym: await pseudonymize(ctx.pseudonymKey, b.patient.id),
      ageYears: subject.ageYears,
      gender: subject.gender,
      // Geo generalization: REGION only (never village/commune/address/city).
      region: b.patient.region,
      pregnancyStatus: reducePregnancyStatus(b.pregnancies),
      diagnoses: disclose ? dx : dx.map(({ code }) => ({ code })),
      // Local vocabulary, not gated by the ICD-10 disclosure rule above: codes only, never narrative.
      allergenCodes: subject.allergenCodes,
      historyCodes: subject.historyCodes,
    })
  }

  const { kept, suppressed, minClassSize } = kAnonymize(inputs.map(toExportRow), k)
  const csv = toCsv(kept)
  const fhirBundle = toDeidentifiedFhirBundle(kept)

  // Audit label carries counts only, never identity.
  await logAccess(
    db,
    {
      actor: ctx.actor,
      action: 'export',
      targetType: 'research-cohort',
      targetLabel: `n=${kept.length}, k=${k}, suppressed=${suppressed}, dx_kept=${diagnosisCodesWithheld}`,
      reason: researchExportAuditReason(protocolRef, opts.studyId),
    },
    repos.keyProvider,
  )

  return {
    csv,
    fhirBundle,
    included: kept.length,
    suppressed,
    k,
    minClassSize,
    diagnosisCodesWithheld,
    studyId: opts.studyId,
    protocolRef,
  }
}
