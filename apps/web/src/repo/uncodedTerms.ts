import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Observation, UncodedTerm } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { getConcept } from '@/clinical/registry'
import { isConceptCodeLike } from '@kenelafia/domain/coding'
import { countUncodedTerms, type UncodedTermCounts } from '@/omop/clinicalFacts'

/**
 * The coding queue for uncoded terms — capturing a free-text clinical term the signed pack has no
 * code for, and the terminologist workflow that later maps or dismisses it.
 *
 * A clinician writes a diagnosis the pack has no code for; it lands as a `valueType: 'string'`
 * observation, and the OMOP projection (`scalarFacts`) drops every string value to keep PHI off the
 * research boundary, silently losing the fact to analysis. This module files it into a queue
 * (`UncodedTerm`), linked to its source observation, so a terminologist can assign it a controlled
 * code and grow the pack from actual field demand.
 *
 * Guarded by `clinical:write` — the capture is a side effect of recording a diagnosis, and resolving
 * the queue is curation over already-recorded clinical data.
 */

class UncodedTermNotFoundError extends Error {
  readonly code = 'UNCODED_TERM_NOT_FOUND'
  constructor(id: string) {
    super(`No UncodedTerm with id ${id}.`)
    this.name = 'UncodedTermNotFoundError'
  }
}

/**
 * A lifecycle transition was requested from a state that does not allow it. The two terminal states
 * (`mapped`, `rejected`) are reached only from `proposed`: re-deciding a resolved term is a
 * deliberate NEW uncoded term, never a concurrent overwrite that per-field LWW would silently keep.
 */
export class UncodedTermStateError extends Error {
  readonly code = 'UNCODED_TERM_STATE'
  constructor(
    readonly id: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(`UncodedTerm ${id} cannot move from '${from}' to '${to}': only 'proposed' may transition.`)
    this.name = 'UncodedTermStateError'
  }
}

/**
 * The terminologist put something that is not a controlled code into `assignedCode`. Refused, not
 * stored: a free-text sentence there would be EXPORTED (the mapped fact carries this value), and
 * that is exactly the PHI leak the sealed pack exists to prevent.
 */
export class InvalidAssignedCodeError extends Error {
  readonly code = 'INVALID_ASSIGNED_CODE'
  constructor(value: string) {
    super(`'${value}' is not a controlled concept code; an assigned code is never free text.`)
    this.name = 'InvalidAssignedCodeError'
  }
}

/** Trims optional free text, collapsing a blank or absent value to `undefined` (never `''`). */
function trimToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

interface FileUncodedTermInput {
  patientId: string
  encounterId: string
  /** The source `Observation` whose free-text value is being filed. */
  obsId: string
  /** The concept the free text was entered under (e.g. `diagnostic-principal`). */
  conceptCode: string
  /** What the clinician typed, verbatim. */
  typedText: string
  /** Clinical instant of the source observation — the export's event date. */
  effectiveDateTime: string
}

/** The uncoded term already filed for a source observation, if any (idempotency + link). */
async function uncodedTermForObservation(
  db: KenelafiaDB,
  repos: Repositories,
  obsId: string,
): Promise<UncodedTerm | undefined> {
  // `obsId` is a clearKey → this reads the raw row on the `[del+obsId]` index, no decryption.
  const rows = await db.uncodedTerms.where('[del+obsId]').equals([0, obsId]).toArray()
  const first = rows[0]
  return first ? repos.uncodedTerms.get(first.id) : undefined
}

/**
 * Files a free-text term into the coding queue as `proposed`. IDEMPOTENT per source observation: a
 * re-save of the same observation returns the term already filed rather than stacking duplicates.
 *
 * An empty term is a no-op that returns `undefined` — there is nothing to code, and filing a blank
 * would only add noise to the queue. A non-empty term is always captured: a term absent from the
 * pack is never dropped.
 */
async function fileUncodedTerm(
  db: KenelafiaDB,
  repos: Repositories,
  input: FileUncodedTermInput,
  ctx: WriteContext,
): Promise<UncodedTerm | undefined> {
  assertPermissionForContext(ctx, 'clinical:write')
  const typedText = input.typedText.trim()
  if (!typedText) return undefined
  const existing = await uncodedTermForObservation(db, repos, input.obsId)
  if (existing) return existing
  return repos.uncodedTerms.create(
    {
      patientId: input.patientId,
      encounterId: input.encounterId,
      obsId: input.obsId,
      conceptCode: input.conceptCode,
      effectiveDateTime: input.effectiveDateTime,
      typedText,
      state: 'proposed',
    },
    ctx,
  )
}

/**
 * Files the free text of a NARRATIVE-DIAGNOSIS observation into the coding queue — the one write
 * path that turns an uncoded diagnosis into a term a terminologist can code.
 *
 * Scoped to `isNarrativeDiagnosis` concepts (`diagnostic-principal`, `diagnostic-secondaire`): those
 * are diagnoses a clinician wrote in free text because the signed pack carries no code for the
 * general-medicine case, which is exactly the fact `scalarFacts` drops at export. Other free-text
 * fields — a chief complaint, a note — are intentional narrative, not an uncoded term, and are left
 * untouched. A retracted diagnosis (`entered-in-error`) is not a term to code.
 *
 * NOT best-effort: it runs in the same call as the observation write and throws on failure. A
 * silently-skipped capture would lose the term at export with no trace, which is what the queue
 * exists to stop.
 */
export async function captureUncodedTerm(
  db: KenelafiaDB,
  repos: Repositories,
  obs: Observation,
  ctx: WriteContext,
): Promise<void> {
  const concept = getConcept(obs.conceptCode)
  if (!concept?.isNarrativeDiagnosis) return
  if (obs.status === 'entered-in-error') return
  if (typeof obs.value !== 'string' || !obs.value.trim()) return
  await fileUncodedTerm(
    db,
    repos,
    {
      patientId: obs.patientId,
      encounterId: obs.encounterId,
      obsId: obs.id,
      conceptCode: obs.conceptCode,
      typedText: obs.value,
      effectiveDateTime: obs.effectiveDateTime,
    },
    ctx,
  )
}

/**
 * The coding queue: every term still awaiting a terminologist, newest clinical event first.
 *
 * Filtered on the cleartext `[del+state]` index, THEN hydrated — never the other way round, so no
 * sealed free text is decrypted for a term the caller will not read. The date sort is in memory:
 * the compound state index does not carry the ordering, and the queue is small.
 */
export async function listWaitingUncodedTerms(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<UncodedTerm[]> {
  const rows = await db.uncodedTerms.where('[del+state]').equals([0, 'proposed']).toArray()
  return (await repos.uncodedTerms.hydrateRows(rows)).sort((a, b) =>
    a.effectiveDateTime < b.effectiveDateTime ? 1 : -1,
  )
}

/**
 * Every live uncoded term of the site tallied by state: how many terms still wait, and how many
 * were coded or dismissed — a term that is not exported stays COUNTED, shown beside the queue.
 * `state` and `del` are clear on the raw row, so the tally decrypts nothing.
 */
export async function uncodedTermCounts(db: KenelafiaDB): Promise<UncodedTermCounts> {
  return countUncodedTerms(await db.uncodedTerms.where('del').equals(0).toArray())
}

export interface MapUncodedTermInput {
  /** The controlled concept code assigned to the term — validated, never free text. */
  assignedCode: string
  /** Optional label to keep beside the code, e.g. the catalogue label picked. Never exported. */
  retainedLabel?: string
}

/**
 * Resolves an uncoded term to a controlled code: `proposed → mapped`. The fact then exports on
 * `assignedCode`. Refuses a non-code value (see {@link InvalidAssignedCodeError}) and any source
 * state other than `proposed`.
 */
export async function mapUncodedTerm(
  _db: KenelafiaDB,
  repos: Repositories,
  id: string,
  input: MapUncodedTermInput,
  ctx: WriteContext,
): Promise<UncodedTerm> {
  assertPermissionForContext(ctx, 'clinical:write')
  const assignedCode = input.assignedCode.trim()
  if (!isConceptCodeLike(assignedCode)) throw new InvalidAssignedCodeError(input.assignedCode)
  const current = await repos.uncodedTerms.get(id)
  if (!current) throw new UncodedTermNotFoundError(id)
  if (current.state !== 'proposed') throw new UncodedTermStateError(id, current.state, 'mapped')
  return repos.uncodedTerms.update(
    id,
    { state: 'mapped', assignedCode, retainedLabel: trimToUndefined(input.retainedLabel) },
    ctx,
  )
}

/** Dismisses an uncoded term: `proposed → rejected`. Kept and counted, never exported. */
export async function dismissUncodedTerm(
  _db: KenelafiaDB,
  repos: Repositories,
  id: string,
  reason: string | undefined,
  ctx: WriteContext,
): Promise<UncodedTerm> {
  assertPermissionForContext(ctx, 'clinical:write')
  const current = await repos.uncodedTerms.get(id)
  if (!current) throw new UncodedTermNotFoundError(id)
  if (current.state !== 'proposed') throw new UncodedTermStateError(id, current.state, 'rejected')
  return repos.uncodedTerms.update(
    id,
    { state: 'rejected', rejectionReason: trimToUndefined(reason) },
    ctx,
  )
}
