import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type {
  DerivationProvenance,
  Encounter,
  EncounterPerformer,
  Observation,
  ObservationSource,
  ObservationValue,
} from '@kenelafia/domain/entities'
import {
  EntityNotFoundError,
  UnknownConceptError,
  UnstampedDerivationError,
} from '@kenelafia/domain/errors'
import {
  defaultPerformers,
  performerProblems,
  primaryPerformerId,
} from '@kenelafia/domain/encounterPerformer'
import type { ProgramId } from '@kenelafia/domain/programs'
import { localCodeOf } from '@kenelafia/domain/coding'
import { localCalendarDate } from '@/core/clock'
import { programIdFromEncounterType } from '@/clinical/catalog'
import { readableEncounters } from '@kenelafia/domain/sensitiveEncounter'
import {
  assertPermissionForContext,
  canWithOverrides,
  type PermissionOverrides,
  type Role,
} from '@kenelafia/api-contract'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { CodeableConcept } from '@kenelafia/domain/coding'
import { getConcept, conceptToCodeable } from '@/clinical/registry'
import { gestationalAge } from '@/clinical/obstetric'
import { deterministicUuid } from '@/core/ids'
import { mergedAliasIds } from './patients'
import { captureUncodedTerm } from './uncodedTerms'

/**
 * Live rows that no other live row replaces. A correction cut before voiding the old value leaves
 * both undeleted; the old one is still named in `supersedes` and must not read as active.
 */
export function withoutSuperseded<T extends { id: string; supersedes?: string }>(
  rows: readonly T[],
): T[] {
  const superseded = new Set<string>()
  for (const row of rows) if (row.supersedes) superseded.add(row.supersedes)
  return rows.filter((row) => !superseded.has(row.id))
}

/** Serializes upserts per (encounter, concept) — crypto async forbids Dexie parent transactions. */
const observationWriteTail = new Map<string, Promise<unknown>>()

async function withObservationWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = observationWriteTail.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const run = prev.then(() => gate)
  observationWriteTail.set(key, run)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (observationWriteTail.get(key) === run) observationWriteTail.delete(key)
  }
}

/**
 * Encounter (visit) + Observation (measurement) — append-only clinical pillar. A correction never
 * modifies an Observation in place: it creates a new one that `supersedes` the old, then voids the
 * old, so history stays fully preserved and auditable.
 */

/** Encounter type CodeableConcept (ANC visit rank). */
export function encounterTypeConcept(code: string, label: string): CodeableConcept {
  return { coding: [{ system: CODE_SYSTEM.encounterType, code, display: label }], text: label }
}

export interface StartEncounterInput {
  /** A fixed id, for an encounter that must exist once whoever starts it (a labour's). */
  id?: string
  patientId: string
  pregnancyId?: string
  typeCode: string // visit rank (e.g. 'CPN1')
  typeLabel: string
  at: string // encounter start (ISO)
  lmp?: string // pregnancy LMP → freezes visit gestational age
  /**
   * Providers of the act. Defaults to the acting user as the sole `primary` performer — the visit is
   * attributed to whoever conducts it, captured now, not to whoever later opens the record.
   */
  performers?: EncounterPerformer[]
}

/** Starts a visit. Freezes gestational age (in days) at encounter time. */
export async function startEncounter(
  _db: KenelafiaDB,
  repos: Repositories,
  input: StartEncounterInput,
  ctx: WriteContext,
): Promise<Encounter> {
  assertPermissionForContext(ctx, 'clinical:write')
  const ga = input.lmp ? gestationalAge(input.lmp, input.at) : null
  const performers = input.performers ?? defaultPerformers(ctx.userId)
  assertWellFormedPerformers(performers)
  return repos.encounters.create(
    {
      ...(input.id ? { id: input.id } : {}),
      patientId: input.patientId,
      pregnancyId: input.pregnancyId,
      type: encounterTypeConcept(input.typeCode, input.typeLabel),
      status: 'in-progress',
      periodStart: input.at,
      gestationalAgeDays: ga?.totalDays,
      performers,
    },
    ctx,
  )
}

/** Thrown when a performer list breaks an attribution invariant (no primary, duplicate, …). */
export class MalformedPerformersError extends Error {
  constructor(problems: ReturnType<typeof performerProblems>) {
    super(`Encounter performers are malformed: ${problems.map((p) => p.kind).join(', ')}`)
    this.name = 'MalformedPerformersError'
  }
}

function assertWellFormedPerformers(performers: readonly EncounterPerformer[]): void {
  const problems = performerProblems(performers)
  if (problems.length > 0) throw new MalformedPerformersError(problems)
}

/** Closes a visit ('finished' status + period end + optional next appointment). */
export async function finishEncounter(
  _db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  at: string,
  ctx: WriteContext,
  nextAppointmentDate?: string,
): Promise<Encounter> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.encounters.update(
    encounterId,
    { status: 'finished', periodEnd: at, nextAppointmentDate },
    ctx,
  )
}

/** Cancels a visit (without deleting observations already entered). */
export async function cancelEncounter(
  _db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  ctx: WriteContext,
): Promise<Encounter> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.encounters.update(encounterId, { status: 'cancelled' }, ctx)
}

/**
 * Marks a visit as sensitive (`true`) or clears the mark (`false`). The flag is a clearKey so the
 * read gate and the till can see it without the DEK. RBAC `clinical:write`.
 */
export async function markEncounterSensitive(
  _db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  sensitive: boolean,
  ctx: WriteContext,
): Promise<Encounter> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.encounters.update(encounterId, { sensitive }, ctx)
}

export type EncounterListAccess = {
  /**
   * When false, visits marked `sensitive` are omitted. Omit the whole object
   * for system / derivation readers that must see every visit (programs, pathway rules).
   */
  mayReadSensitive: boolean
}

/** User-view access derived from the signed-in session (role + UserPolicy overrides). */
export function encounterListAccessForSession(session: {
  user: { role: Role }
  permissionOverrides?: Partial<PermissionOverrides> | null
}): EncounterListAccess {
  return {
    mayReadSensitive: canWithOverrides(
      session.user.role,
      session.permissionOverrides,
      'clinical:read:sensitive',
    ),
  }
}

/** Active visits for a patient (or pregnancy), most recent first. */
export async function listEncounters(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  pregnancyId?: string,
  access?: EncounterListAccess,
): Promise<Encounter[]> {
  // Also sweep records merged into this one (their visits keep the old patientId).
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.encounters.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  // `pregnancyId` and `periodStart` are cleartext (sealOptions): filter and sort stay on raw rows.
  // `type`, `status` and `gestationalAgeDays` are sealed, so callers need the hydrated row.
  // The sensitive mark is also a clear key: drop marked rows before hydrate when the viewer lacks
  // the right, so a denied sealed payload is never opened on a user-view path.
  const readable = access == null ? rows : readableEncounters(rows, access.mayReadSensitive)
  const filtered = pregnancyId ? readable.filter((e) => e.pregnancyId === pregnancyId) : readable
  const hydrated = await repos.encounters.hydrateRows(filtered)
  // Total-order comparator (returns 0 on equality) + id tie-break → stable deterministic sort.
  return hydrated.sort((a, b) => {
    if (a.periodStart !== b.periodStart) return a.periodStart < b.periodStart ? 1 : -1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/**
 * The calendar day a visit belongs to, on this workstation. A visit started from the chart stores its
 * local day (`'YYYY-MM-DD'`); one stored as an instant is read in the workstation's zone.
 */
function encounterDay(e: Pick<Encounter, 'periodStart'>): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(e.periodStart) ? e.periodStart : localCalendarDate(e.periodStart)
}

/**
 * The encounter a labour's partogram is recorded on. It stays in progress until the birth is
 * recorded, and is followed from the labour ward, not reopened as a visit's form.
 */
export const LABOR_ENCOUNTER_TYPE = { code: 'LABOR', label: 'Travail' } as const

/** A visit, filled in through a form: every encounter but a labour's. */
export function isVisit(e: Pick<Encounter, 'type'>): boolean {
  return (localCodeOf(e.type) ?? e.type.text) !== LABOR_ENCOUNTER_TYPE.code
}

/** The patient's visits still in progress, most recent first — the ones a clinician can resume. */
export async function listOpenEncounters(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  access?: EncounterListAccess,
): Promise<Encounter[]> {
  return (await listEncounters(db, repos, patientId, undefined, access)).filter(
    (e) => e.status === 'in-progress' && isVisit(e),
  )
}

export interface OpenEncounterQuery {
  patientId: string
  /** The clinician who would start the visit: the open visit must be theirs (primary performer). */
  practitionerId: string
  /** Local calendar day, `'YYYY-MM-DD'`. */
  day: string
  /** Same programme only: an open malaria visit is not resumed for a CPN. */
  programId: ProgramId
}

/**
 * The visit to RESUME instead of starting a second one: still in progress, same patient, same
 * clinician, same day, same programme. Without it, each press of "Démarrer" in the waiting room
 * would create a new encounter, fragmenting one consultation across several records.
 */
export async function findOpenEncounter(
  db: KenelafiaDB,
  repos: Repositories,
  query: OpenEncounterQuery,
): Promise<Encounter | undefined> {
  return (await listOpenEncounters(db, repos, query.patientId)).find(
    (e) =>
      primaryPerformerId(e) === query.practitionerId &&
      encounterDay(e) === query.day &&
      programIdFromEncounterType(localCodeOf(e.type) ?? e.type.text) === query.programId,
  )
}

export interface RecordObservationInput {
  encounterId: string
  patientId: string
  pregnancyId?: string
  conceptCode: string
  value: ObservationValue
  effectiveDateTime: string
  derived?: boolean
  /** Recipe behind a derived value — see `DerivationProvenance`. Required whenever `derived`. */
  derivedFrom?: DerivationProvenance
  /**
   * Which form field produced this fact. Resolved by the caller at write time and never
   * recomputed: see `ObservationSource`. Absent for facts entered outside a form (vitals panel,
   * lab result).
   */
  sourceForm?: ObservationSource
}

/** Builds Observation body from concept dictionary (valueType, unit, code). */
function observationDraft(input: RecordObservationInput, supersedes?: string) {
  const concept = getConcept(input.conceptCode)
  if (!concept) throw new UnknownConceptError(input.conceptCode)
  // Fail-closed: a system-written value that cannot name its rule is worse than no value, since it
  // reads as a clinician's own entry. Refuse at the write boundary rather than trust every call
  // site to remember.
  if (input.derived && !input.derivedFrom) {
    throw new UnstampedDerivationError(input.conceptCode)
  }
  return {
    patientId: input.patientId,
    encounterId: input.encounterId,
    pregnancyId: input.pregnancyId,
    code: conceptToCodeable(input.conceptCode),
    conceptCode: input.conceptCode,
    valueType: concept.valueType,
    value: input.value,
    unit: concept.unit,
    unitCode: concept.unitCode,
    status: 'final' as const,
    effectiveDateTime: input.effectiveDateTime,
    supersedes,
    derived: input.derived,
    derivedFrom: input.derivedFrom,
    sourceForm: input.sourceForm,
  }
}

/** Records a new Observation (measurement) tied to a visit. */
export async function recordObservation(
  _db: KenelafiaDB,
  repos: Repositories,
  input: RecordObservationInput,
  ctx: WriteContext,
): Promise<Observation> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.observations.create(observationDraft(input), ctx)
}

/**
 * Active Observations for a concept in a visit, in the order of `byEffectiveTime`.
 *
 * Must hydrate before filtering on `conceptCode` (sealed — testing the raw row never matches).
 * `deletedAt` is cleartext and can stay in the Dexie filter. The filter cannot move to the index
 * either way, since `conceptCode` is not stored in clear; the decryption cost is bounded to one
 * visit's observations, unlike a patient's full history.
 */
async function activeObservations(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  conceptCode: string,
): Promise<Observation[]> {
  const rows = await db.observations
    .where('encounterId')
    .equals(encounterId)
    .filter((o) => o.deletedAt == null)
    .toArray()
  const hydrated = await repos.observations.hydrateRows(rows)
  return withoutSuperseded(
    hydrated.filter((o): o is Observation => o?.conceptCode === conceptCode),
  ).sort(byEffectiveTime)
}

/** Oldest first, by the time of the measure, then by id: one order for every reader. */
function byEffectiveTime(a: Observation, b: Observation): number {
  if (a.effectiveDateTime !== b.effectiveDateTime)
    return a.effectiveDateTime < b.effectiveDateTime ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * The value of a measure for a visit. Normally there is one; two workstations that had not synced
 * can each have written theirs. The last one is the one the other readers take for that visit.
 */
export async function findActiveObservation(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  conceptCode: string,
): Promise<Observation | undefined> {
  return (await activeObservations(db, repos, encounterId, conceptCode)).at(-1)
}

/** Observation value equality, robust to multiple answers (code arrays). */
export function sameObservationValue(
  a: ObservationValue | undefined,
  b: ObservationValue | undefined,
): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i])
  if (Array.isArray(a) || Array.isArray(b)) return false
  return a === b
}

/**
 * Append-only correction: creates a new Observation that `supersedes` the old, then voids the old.
 * Two writes (crypto forbids one Dexie transaction around both). The new row's id comes from the
 * old one, so doing the action again after a cut finds it instead of writing a second correction;
 * voiding the old row is last, and until then readers treat it as superseded
 * ({@link withoutSuperseded}).
 */
export async function correctObservation(
  _db: KenelafiaDB,
  repos: Repositories,
  oldId: string,
  value: ObservationValue,
  ctx: WriteContext,
  /**
   * Provenance of the corrected value. Supplied when the caller re-derived it (today's rules, so it
   * needs today's stamp); omitted for a plain correction, where the previous recipe carries
   * forward instead of being silently dropped.
   */
  derivedFrom?: DerivationProvenance,
  /**
   * Provenance of the field, when the correction comes from a form. Omitted for a correction made
   * outside one, where the previous back-link carries forward too (same reasoning as `derivedFrom`).
   */
  sourceForm?: ObservationSource,
): Promise<Observation> {
  assertPermissionForContext(ctx, 'clinical:write')
  const old = await repos.observations.getIncludingDeleted(oldId)
  if (!old) throw new EntityNotFoundError('Observation', oldId)
  const id = await deterministicUuid(ctx.siteId, 'observation-correction', oldId)
  const next =
    (await repos.observations.getIncludingDeleted(id)) ??
    (await repos.observations.create(
      {
        id,
        ...observationDraft(
          {
            encounterId: old.encounterId,
            patientId: old.patientId,
            pregnancyId: old.pregnancyId,
            conceptCode: old.conceptCode,
            value,
            effectiveDateTime: old.effectiveDateTime,
            derived: old.derived,
            derivedFrom: derivedFrom ?? old.derivedFrom,
            sourceForm: sourceForm ?? old.sourceForm,
          },
          oldId,
        ),
      },
      ctx,
    ))
  if (old.deletedAt == null) {
    await repos.observations.softDelete(oldId, `Corrected by ${next.id}`, ctx)
  }
  return next
}

/** Voids (append-only) the active Observation for a concept in a visit, if it exists. */
export async function clearObservation(
  _db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  conceptCode: string,
  ctx: WriteContext,
): Promise<void> {
  assertPermissionForContext(ctx, 'clinical:write')
  const existing = await findActiveObservation(_db, repos, encounterId, conceptCode)
  if (existing) await repos.observations.softDelete(existing.id, 'Cleared', ctx)
}

/**
 * Writes a concept value for a visit: create if absent, correct (supersede) if different, no-op if
 * identical. Lock per (visit, concept) for "≤ 1 active obs" invariant without parent transaction
 * (crypto async forbids nested Dexie tx with hydrate).
 *
 * Two workstations that had not synced can still leave two. A correction replaces both, or another
 * reader could still take the old one (the weight doses are checked with, for one); a save that
 * changes nothing leaves both. Never use it for a measure taken several times in one visit
 * (`partogram.ts`).
 */
export async function saveObservation(
  db: KenelafiaDB,
  repos: Repositories,
  input: RecordObservationInput,
  ctx: WriteContext,
): Promise<Observation> {
  assertPermissionForContext(ctx, 'clinical:write')
  const lockKey = `${input.encounterId}:${input.conceptCode}`
  return withObservationWriteLock(lockKey, async () => {
    const active = await activeObservations(db, repos, input.encounterId, input.conceptCode)
    const existing = active.at(-1)
    const obs = !existing
      ? await recordObservation(db, repos, input, ctx)
      : sameObservationValue(existing.value, input.value)
        ? existing
        : await correctObservation(
            db,
            repos,
            existing.id,
            input.value,
            ctx,
            input.derivedFrom,
            input.sourceForm,
          )
    if (obs !== existing) {
      for (const other of active.slice(0, -1)) {
        await repos.observations.softDelete(other.id, `Corrected by ${obs.id}`, ctx)
      }
    }
    // A free-text diagnosis the pack cannot code is filed into the coding queue, so the export
    // dropping its text does not lose the fact. Idempotent per observation, and a no-op for
    // every non-narrative concept — see `captureUncodedTerm`.
    await captureUncodedTerm(db, repos, obs, ctx)
    return obs
  })
}

/**
 * Active observations for a visit (current form state), oldest first (`byEffectiveTime`). A reader
 * that keeps one value per measure keeps the last: the one doses are checked with.
 */
export async function encounterObservations(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
): Promise<Observation[]> {
  const rows = await db.observations.where('encounterId').equals(encounterId).toArray()
  const active = rows.filter((o) => o.deletedAt == null)
  return withoutSuperseded(await repos.observations.hydrateRows(active)).sort(byEffectiveTime)
}

/**
 * Concept codes that still have more than one active value on a visit (two workstations that had
 * not synced). Derived rows are ignored: they follow the entered measure. Sorted for stable UI.
 */
export function concurrentActiveConceptCodes(
  observations: readonly Pick<Observation, 'conceptCode' | 'derived'>[],
): string[] {
  const counts = new Map<string, number>()
  for (const o of observations) {
    if (o.derived) continue
    counts.set(o.conceptCode, (counts.get(o.conceptCode) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([code]) => code)
    .sort()
}

/** All active Observations for a pregnancy (longitudinal flowsheet). */
export async function pregnancyObservations(
  db: KenelafiaDB,
  repos: Repositories,
  pregnancyId: string,
): Promise<Observation[]> {
  const rows = await db.observations.where('pregnancyId').equals(pregnancyId).toArray()
  const active = rows.filter((o) => o.deletedAt == null)
  return withoutSuperseded(await repos.observations.hydrateRows(active))
}

/**
 * All active Observations for a patient (all concepts, all visits), sweeping merged records — SSOT
 * of longitudinal follow-up at patient level (vitals curves). Includes derived (BMI);
 * excludes superseded versions (soft-delete by correction, or still named in `supersedes` after a
 * cut that has not voided them yet).
 */
export async function patientObservations(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Observation[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(aliasIds.map((id) => db.observations.where('patientId').equals(id).toArray()))
  ).flat()
  const active = rows.filter((o) => o.deletedAt == null)
  return withoutSuperseded(await repos.observations.hydrateRows(active))
}

/** Latest known value for a concept for prefill (prior visits, excluding current visit). */
export async function latestObservationValue(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  conceptCode: string,
  excludeEncounterId?: string,
): Promise<unknown> {
  const series = await observationSeries(db, repos, patientId, conceptCode)
  for (let i = series.length - 1; i >= 0; i--) {
    const o = series[i]
    if (excludeEncounterId && o.encounterId === excludeEncounterId) continue
    if (!o.derived) return o.value
  }
  return undefined
}

/** Concept code of the weight vital (kg) — SSOT for the dose/weight/age barrier. */
const WEIGHT_CONCEPT_CODE = 'poids'

/**
 * Last known weight in kilograms for a patient, or `undefined` when none is on file.
 *
 * `buildPatientVitals` cannot serve the dose/weight/age barrier (`domain/prescriptionSafety.ts`):
 * it discards any concept measured fewer than twice, so a patient weighed once returns nothing.
 * This accessor returns the most recent non-derived value across all visits instead.
 *
 * A missing weight resolves to `undefined`, not an error: absence becomes a `dose-unverifiable`
 * finding, never a silent pass. A read that throws is a different fact and propagates, the same
 * fail-closed split the allergy read makes.
 */
export async function lastKnownWeightKg(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<number | undefined> {
  const v = await latestObservationValue(db, repos, patientId, WEIGHT_CONCEPT_CODE)
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined
}

/** Prefills fields marked `prefillFromPrevious` from history. */
export async function prefillFromHistory(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  conceptCodes: string[],
  excludeEncounterId?: string,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  await Promise.all(
    conceptCodes.map(async (code) => {
      const v = await latestObservationValue(db, repos, patientId, code, excludeEncounterId)
      if (v != null && v !== '') out[code] = v
    }),
  )
  return out
}

/**
 * Longitudinal series for a concept for a patient (flowsheet/curves), by clinical date.
 *
 * Must hydrate before filtering on `conceptCode`: it is sealed (`sealOptions.ts` keeps only FKs,
 * `effectiveDateTime` and `supersedes` cleartext), so filtering the raw row never matches and
 * returns empty. The filter cannot move to the index either way, since `conceptCode` is not stored
 * in clear — decrypting every patient observation to keep one concept is the accepted cost.
 */
export async function observationSeries(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  conceptCode: string,
): Promise<Observation[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.observations.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  const hydrated = await repos.observations.hydrateRows(rows)
  return withoutSuperseded(
    hydrated.filter((o): o is Observation => o?.conceptCode === conceptCode),
  ).sort(byEffectiveTime)
}
