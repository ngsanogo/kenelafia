import type { Consent, ConsentDecision, ConsentPurpose } from './entities'

/**
 * Granular consent by purpose — PURE testable logic.
 *
 * Append-only model (see `entities.ts` Consent): each grant/revocation is a record. The EFFECTIVE
 * decision for a purpose = the most recent. "Most recent" = max `updatedAt` (comparable ISO), tie-broken
 * by `version` then `id` — deterministic and independent of HLC.
 */

export interface ConsentPurposeDef {
  id: ConsentPurpose
  label: string
  description: string
  /** SECONDARY use (research/quality/sharing) — requires explicit consent (local law). */
  secondaryUse: boolean
}

export const CONSENT_PURPOSES: readonly ConsentPurposeDef[] = [
  {
    id: 'care',
    label: 'Soins',
    description: 'Utilisation du dossier pour la prise en charge du patient.',
    secondaryUse: false,
  },
  {
    id: 'quality',
    label: 'Qualité & pilotage',
    description: 'Statistiques agrégées internes et rapports SNIS/DHIS2 (données agrégées).',
    secondaryUse: true,
  },
  {
    id: 'research',
    label: 'Recherche',
    description: 'Réutilisation pseudonymisée pour la recherche clinique (RWD/RWE).',
    secondaryUse: true,
  },
  {
    id: 'data-sharing',
    label: 'Partage',
    description: 'Partage de données avec des partenaires, sous garanties (transferts encadrés).',
    secondaryUse: true,
  },
  {
    id: 'secondary-reuse',
    label: 'Réutilisation secondaire',
    description:
      'Réutilisation du dossier hors soins (entrepôt hospitalier, statistiques hors établissement). Une opposition datée bloque ces exports.',
    secondaryUse: true,
  },
  {
    id: 'sms-reminders',
    label: 'Rappels par SMS',
    description: 'Confirmation et rappels de rendez-vous par SMS, au numéro du dossier.',
    secondaryUse: false,
  },
] as const

const PURPOSE_BY_ID = new Map<ConsentPurpose, ConsentPurposeDef>(CONSENT_PURPOSES.map((p) => [p.id, p]))

export function getConsentPurpose(id: ConsentPurpose): ConsentPurposeDef | undefined {
  return PURPOSE_BY_ID.get(id)
}

/**
 * True if `a` should win over `b` (updatedAt, then version, then DENY, then id).
 *
 * This tie-break only applies to CONCURRENT heads — two decisions where neither supersedes the other.
 * Unlikely on a single workstation; common now that consent replicates, with two workstations recording
 * without seeing each other.
 *
 * Hence the `deny` tier BEFORE `id`: tie-breaking deny vs permit by id would randomize the right to
 * use patient data. Harms are not symmetric — excluding a consenting patient loses data; including one
 * who refused violates their decision and applicable data-protection law. When in doubt, deny.
 *
 * ⚠️ Assumed limit: order relies on `updatedAt`, a wall clock. Desynchronized workstations can let an
 * older decision win. Moving to HLC order would be a legal semantic change — human review required, not
 * here.
 */
function isNewer(a: Consent, b: Consent): boolean {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt
  if (a.version !== b.version) return a.version > b.version
  if (a.decision !== b.decision) return a.decision === 'deny'
  return a.id > b.id
}

/**
 * Head of the append-only chain per KEY. "Head" = a record that NO other replaces (`supersedes`) —
 * deterministic and clock-independent (robust to decisions in the same millisecond). `isNewer` only
 * tie-breaks if, exceptionally, multiple heads coexist for one key (no chaining). `keyOf` chooses
 * granularity: by purpose, or purpose§study (research).
 */
function latestConsentBy(records: Consent[], keyOf: (c: Consent) => string): Map<string, Consent> {
  const active = records.filter((c) => c.deletedAt == null)
  const superseded = new Set<string>()
  for (const c of active) if (c.supersedes) superseded.add(c.supersedes)
  const byKey = new Map<string, Consent>()
  for (const c of active) {
    if (superseded.has(c.id)) continue // replaced by a newer decision
    const key = keyOf(c)
    const current = byKey.get(key)
    if (!current || isNewer(c, current)) byKey.set(key, c)
  }
  return byKey
}

/** Latest ACTIVE decision per purpose (historical grain — research seen "all studies combined"). */
export function latestConsentPerPurpose(records: Consent[]): Map<ConsentPurpose, Consent> {
  return latestConsentBy(records, (c) => c.purpose) as Map<ConsentPurpose, Consent>
}

export function effectiveDecision(
  records: Consent[],
  purpose: ConsentPurpose,
): ConsentDecision | undefined {
  return latestConsentPerPurpose(records).get(purpose)?.decision
}

/** True ONLY if the latest decision for the purpose is an explicit permit (default = deny). */
export function isPermitted(records: Consent[], purpose: ConsentPurpose): boolean {
  return effectiveDecision(records, purpose) === 'permit'
}

// ---- RESEARCH consent per study ("by purpose, by study, revocable") ----
/**
 * Decision resolution key. For RESEARCH, a decision may target a specific study (`studyId`): each study
 * is an independent track, distinct from GENERAL research consent (no study). For other purposes, the
 * key remains purpose alone.
 */
export function consentScopeKey(purpose: ConsentPurpose, studyId?: string): string {
  return purpose === 'research' && studyId ? `research§${studyId}` : purpose
}

/** Latest ACTIVE decision per SCOPE (purpose, or `research§study`). Fine grain for research. */
export function latestConsentByScope(records: Consent[]): Map<string, Consent> {
  return latestConsentBy(records, (c) => consentScopeKey(c.purpose, c.studyId))
}

/**
 * Effective RESEARCH decision for a patient. A study-specific decision (`studyId`) WINS; otherwise
 * falls back to GENERAL research consent (no study). Without `studyId`, only general consent counts.
 * Returns `undefined` if nothing decided (⇒ excluded, strict opt-in).
 */
export function effectiveResearchDecision(
  records: Consent[],
  studyId?: string,
): ConsentDecision | undefined {
  const byScope = latestConsentByScope(records)
  if (studyId) {
    const specific = byScope.get(consentScopeKey('research', studyId))
    if (specific) return specific.decision // study decision wins (permit OR deny)
  }
  return byScope.get('research')?.decision
}

/**
 * RESEARCH eligibility (LEGAL LOCK): STRICT opt-in — patient included only if effective decision
 * is an EXPLICIT permit. Default, deny, or study deny ⇒ excluded.
 */
export function isEligibleForResearch(records: Consent[], studyId?: string): boolean {
  // Patient-level secondary-reuse opposition blocks research extracts too.
  if (isOpposedToSecondaryReuse(records)) return false
  return effectiveResearchDecision(records, studyId) === 'permit'
}

/**
 * Exclusion from REPORTING / SNIS (`quality` purpose) — opt-OUT, not opt-in.
 *
 * Why opt-out here, when research is strict opt-in: the SNIS report is a public-health obligation of
 * the facility, and it produces only non-nominative AGGREGATES. Strict opt-in would empty a
 * mandatory monthly report — the first time a figure came out wrong, someone would work around the
 * mechanism, and consent would no longer protect anyone. An EXPLICIT refusal, on the other hand, is
 * honoured: that is the "a refusal is never overridden" rule, applied at the only level
 * the legal obligation leaves free.
 */
export function isExcludedFromQualityReporting(records: Consent[]): boolean {
  return latestConsentPerPurpose(records).get('quality')?.decision === 'deny'
}

/**
 * Patient-level opposition to secondary reuse (warehouse ELT, bulk secondary extracts).
 * Explicit `deny` on purpose `secondary-reuse` — dated and append-only like every consent.
 * Absent decision ⇒ not opposed (opt-out). Research still requires its own strict opt-in.
 */
export function isOpposedToSecondaryReuse(records: Consent[]): boolean {
  return effectiveDecision(records, 'secondary-reuse') === 'deny'
}

/** ISO timestamp of the current opposition head, when opposed. */
export function secondaryReuseOppositionAt(records: Consent[]): string | undefined {
  if (!isOpposedToSecondaryReuse(records)) return undefined
  return latestConsentPerPurpose(records).get('secondary-reuse')?.effectiveDate
}

/** Aggregated research eligibility count (no identity) — for the Research dashboard screen. */
export interface ResearchEligibilityTally {
  /** Patients with explicit permit (included). */
  eligible: number
  /** Patients who explicitly denied (excluded, but recorded). */
  denied: number
}

/**
 * Aggregates research eligibility across patients, each represented by THEIR consents. Returns COUNTS
 * only — never identity (absolute rule for research export).
 */
export function tallyResearchEligibility(
  consentsByPatient: Iterable<Consent[]>,
  studyId?: string,
): ResearchEligibilityTally {
  let eligible = 0
  let denied = 0
  for (const records of consentsByPatient) {
    const decision = effectiveResearchDecision(records, studyId)
    if (decision === 'permit') eligible++
    else if (decision === 'deny') denied++
  }
  return { eligible, denied }
}
