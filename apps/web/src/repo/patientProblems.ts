import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import { observationSeries } from './clinical'
import { answerLabel, diagnosisConceptCodes, diagnosisIcd10, getConcept } from '@/clinical/registry'
import type { Condition, ConditionClinicalStatus } from '@kenelafia/domain/entities'
import { isActiveCondition, listPatientConditions } from './conditions'

/**
 * Derived patient problem list: coded diagnoses across all encounters, deduplicated by diagnosis,
 * most recent first. A read-only projection over diagnosis Observations via `observationSeries`
 * (already deduped for merges and drops soft-deleted/superseded rows), unioned with the curated
 * `Condition` list — curation adds the lifecycle (active/resolved, onset) the projection alone
 * cannot know.
 *
 * The ICD-10 code, when the operator's coding pack supplies one, stays a candidate annotation (§7,
 * to be clinically validated).
 */
export interface PatientProblem {
  /** Diagnosis concept the value belongs to (`diagnostic-obstetrical`, `diagnostic-general`…). */
  conceptCode: string
  /** Local answer code — stable identity of the diagnosis. */
  code: string
  /** French label of the diagnosis. */
  label: string
  /** ICD-10 annotation from the operator's coding pack — CANDIDATE, to be validated by a clinician. */
  icd10?: string
  /** Earliest date the diagnosis was recorded ('YYYY-MM-DD'). */
  firstSeen: string
  /** Most recent date the diagnosis was recorded ('YYYY-MM-DD'). */
  lastSeen: string
  /** How many times it was recorded (across visits). */
  count: number
  /** Encounter of the most recent record (deep-link target). */
  lastEncounterId?: string
  /**
   * Lifecycle, when a clinician has curated this problem. `undefined` means projected only — "this
   * was recorded at some visits" is not the same claim as "this patient has this problem", and the
   * UI must not present it as one.
   */
  clinicalStatus?: ConditionClinicalStatus
  /** Curated onset ('YYYY-MM-DD'), distinct from the first date it was recorded. */
  onsetDate?: string
  /** Curated resolution date ('YYYY-MM-DD'). */
  abatementDate?: string
  /** Id of the curated `Condition`, when there is one — the handle for resolve/reactivate. */
  conditionId?: string
  /** Was it asserted as the principal problem of its encounter? */
  isPrimary?: boolean
}

/** Same key on both sides of the union: concept + local code identify a diagnosis. */
function problemKey(conceptCode: string | undefined, code: string): string {
  return `${conceptCode ?? ''}::${code}`
}

/**
 * Projects a curated `Condition` into the shared shape. `firstSeen`/`lastSeen` fall back to the
 * recorded date when there is no projected twin, so the row still sorts correctly by recency.
 */
function fromCondition(c: Condition): PatientProblem {
  const recordedDay = c.recordedAt.slice(0, 10)
  return {
    conceptCode: c.conceptCode ?? '',
    code: c.code,
    label: c.label,
    icd10: c.icd10,
    firstSeen: c.onsetDate ?? recordedDay,
    lastSeen: recordedDay,
    count: 0,
    lastEncounterId: c.encounterId,
    clinicalStatus: c.clinicalStatus,
    onsetDate: c.onsetDate,
    abatementDate: c.abatementDate,
    conditionId: c.id,
    isPrimary: c.isPrimary,
  }
}

/** Builds the patient's problem list from every coded-diagnosis Observation. */
export async function listPatientProblems(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<PatientProblem[]> {
  const byKey = new Map<string, PatientProblem>()

  for (const conceptCode of diagnosisConceptCodes()) {
    const answerSet = getConcept(conceptCode)?.answerSet ?? ''
    const series = await observationSeries(db, repos, patientId, conceptCode)
    for (const o of series) {
      // observationSeries already excludes soft-deleted rows; skip only errors and non single-select
      // values (a multi-select diagnosis carries string[], handled when introduced).
      if (o.status === 'entered-in-error') continue
      if (typeof o.value !== 'string') continue
      const code = o.value
      const at = o.effectiveDateTime.slice(0, 10)
      const key = `${conceptCode}::${code}`
      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, {
          conceptCode,
          code,
          label: answerLabel(answerSet, code),
          icd10: diagnosisIcd10(conceptCode, code),
          firstSeen: at,
          lastSeen: at,
          count: 1,
          lastEncounterId: o.encounterId,
        })
      } else {
        existing.count += 1
        if (at < existing.firstSeen) existing.firstSeen = at
        if (at >= existing.lastSeen) {
          existing.lastSeen = at
          existing.lastEncounterId = o.encounterId
        }
      }
    }
  }

  // ── Union with the curated list ────────────────────────────────────────────
  // A `Condition` for the same (concept, code) enriches its projected twin rather than replacing
  // it: the projection knows how often it was recorded, the curation knows whether it is still live.
  for (const c of await listPatientConditions(db, repos, patientId)) {
    if (c.verificationStatus === 'entered-in-error') continue
    const key = problemKey(c.conceptCode, c.code)
    const projected = byKey.get(key)
    if (!projected) {
      byKey.set(key, fromCondition(c))
      continue
    }
    projected.clinicalStatus = c.clinicalStatus
    projected.onsetDate = c.onsetDate
    projected.abatementDate = c.abatementDate
    projected.conditionId = c.id
    projected.isPrimary = c.isPrimary
    // A curated onset predating the first recorded diagnosis is the truer start of the problem.
    if (c.onsetDate && c.onsetDate < projected.firstSeen) projected.firstSeen = c.onsetDate
  }

  return [...byKey.values()].sort((a, b) =>
    a.lastSeen !== b.lastSeen
      ? a.lastSeen < b.lastSeen
        ? 1
        : -1
      : a.label < b.label
        ? -1
        : a.label > b.label
          ? 1
          : 0,
  )
}

/**
 * The active problems only — what a clinician opening the chart needs first. A problem with no
 * curated `Condition` is excluded: "recorded at three visits" is not an assertion that the patient
 * still has it, and the software must not make that clinical claim on its own.
 */
export async function listActiveProblems(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<PatientProblem[]> {
  const conditions = await listPatientConditions(db, repos, patientId)
  const activeIds = new Set(conditions.filter(isActiveCondition).map((c) => c.id))
  const all = await listPatientProblems(db, repos, patientId)
  return all.filter((p) => p.conditionId != null && activeIds.has(p.conditionId))
}
