import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Consent, ConsentDecision, ConsentPurpose } from '@kenelafia/domain/entities'
import {
  consentScopeKey,
  isExcludedFromQualityReporting,
  latestConsentByScope,
  tallyResearchEligibility,
  type ResearchEligibilityTally,
} from '@kenelafia/domain/consent'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { mergedAliasIds, survivorLookup } from './patients'
import { nowIso } from '@/core/clock'

/**
 * Granular consent read/write. Append-only: each decision is a new record that `supersedes`
 * the previous one for the same purpose — never overwrite.
 */

export interface ConsentInput {
  patientId: string
  purpose: ConsentPurpose
  decision: ConsentDecision
  scope?: string
  studyId?: string
  note?: string
  /** Decision date (default: now). */
  effectiveDate?: string
}

/**
 * Patient consents — select on cleartext index `[del+patientId]`, then hydrate through the
 * repository: `decision` is sealed, so a raw row carries no grant or refusal to read.
 */
export async function listPatientConsents(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Consent[]> {
  /**
   * A merge is non-destructive: the loser's rows keep their own `patientId`, so a patient-scoped
   * read must union over `mergedAliasIds` or it silently misses the loser's consents — and since
   * consent replicates, a gap here reaches the whole establishment.
   */
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.consents.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  const hydrated = await repos.consents.hydrateRows(rows)
  return hydrated.filter((c): c is Consent => c != null)
}

/** Records a consent decision (grant or revocation), chaining on the previous one. */
export async function recordConsent(
  db: KenelafiaDB,
  repos: Repositories,
  input: ConsentInput,
  ctx: WriteContext,
): Promise<Consent> {
  assertPermissionForContext(ctx, 'patient:write')
  // Chain by scope (purpose, or `research§study`): a study decision never replaces general consent
  // nor another study's — each track keeps its own history.
  const scope = consentScopeKey(input.purpose, input.studyId)
  const prior = latestConsentByScope(await listPatientConsents(db, repos, input.patientId)).get(scope)
  return repos.consents.create(
    {
      patientId: input.patientId,
      purpose: input.purpose,
      decision: input.decision,
      scope: input.scope,
      studyId: input.studyId,
      note: input.note,
      effectiveDate: input.effectiveDate ?? nowIso(),
      supersedes: prior?.id,
    },
    ctx,
  )
}

/**
 * Every live decision, by the person it is about: what was noted on a record merged since speaks for
 * the one that stays, and the latest of all counts.
 */
async function consentsByPerson(db: KenelafiaDB, repos: Repositories): Promise<Map<string, Consent[]>> {
  const [consents, survivorOf] = await Promise.all([repos.consents.listActive(), survivorLookup(db)])
  const byPerson = new Map<string, Consent[]>()
  for (const consent of consents) {
    const person = survivorOf(consent.patientId)
    const list = byPerson.get(person)
    if (list) list.push(consent)
    else byPerson.set(person, [consent])
  }
  return byPerson
}

/** Aggregated research consent summary (never a nominal list — absolute export rule). */
export interface ResearchConsentSummary extends ResearchEligibilityTally {
  /** Target study (undefined = general research consent). */
  studyId?: string
  /** Active patient record count (denominator). */
  patientsTotal: number
}

/**
 * Counts, across all active records, how many patients are research-eligible (explicit grant) —
 * strict opt-in. Returns counts only. Groups consents by patient in memory then delegates the
 * decision to the domain (`tallyResearchEligibility`).
 */
export async function summarizeResearchConsent(
  db: KenelafiaDB,
  repos: Repositories,
  studyId?: string,
): Promise<ResearchConsentSummary> {
  // `decision` and `studyId` are sealed, so counting raw rows would read zero eligible patients
  // regardless of actual grants. `patients.count()` stays a legitimate raw read: it touches no
  // sealed field.
  const [byPerson, patientsTotal] = await Promise.all([
    consentsByPerson(db, repos),
    db.patients.where('del').equals(0).count(),
  ])
  const tally = tallyResearchEligibility(byPerson.values(), studyId)
  return { ...tally, studyId, patientsTotal }
}

/**
 * Patients who have explicitly refused the `quality` purpose — excluded from every management
 * report (SNIS/DHIS2). See `isExcludedFromQualityReporting` for the opt-out choice. Their surviving
 * record's id: compare a row through {@link survivorLookup}.
 *
 * Goes through `listActive()`, never raw rows: `decision` and `purpose` are sealed, so counting
 * raw rows would read zero refusals regardless of how many were recorded — the dangerous kind of
 * bug, since an empty set looks like a healthy one.
 */
export async function patientsExcludedFromQualityReporting(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<Set<string>> {
  const excluded = new Set<string>()
  for (const [person, records] of await consentsByPerson(db, repos)) {
    if (isExcludedFromQualityReporting(records)) excluded.add(person)
  }
  return excluded
}
