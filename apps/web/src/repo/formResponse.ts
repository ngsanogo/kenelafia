import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type {
  DerivationProvenance,
  FormDefinitionEntity,
  FormResponse,
  Observation,
  ObservationValue,
} from '@kenelafia/domain/entities'
import type { FormAnswers, FormDefinition } from '@kenelafia/domain/forms'
import { flattenFields, type AnsweredConcept } from '@/forms/engine'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import {
  clearObservation,
  encounterObservations,
  latestObservationValue,
  sameObservationValue,
  saveObservation,
} from './clinical'
import { inTurn } from './inTurn'
import {
  NOTHING,
  canonicalBytes,
  keptFromRecord,
  mergeWithRecord,
  sameValue,
  type Opened,
  type Values,
} from './visitMerge'

/**
 * The one write path from a rendered form to persisted clinical data: saving must never delete an
 * observation just because the current definition no longer asks for its field — that is data
 * from an older version of the form, not something the user blanked.
 *
 * Three facts make this possible: the response is persisted (`FormResponse`), the definition is
 * frozen per version (`FormDefinitionEntity`), and each observation carries its back-link
 * (`Observation.sourceForm`) rather than relying on whatever definition is current.
 */

/**
 * Save or draft refused because the encounter is finished or cancelled. Fail-closed for a form that
 * stayed open after a colleague closed the visit (same machine or after sync).
 */
export class EncounterClosedError extends Error {
  readonly code = 'ENCOUNTER_CLOSED'
  constructor(readonly encounterId: string) {
    super(`Encounter ${encounterId} is no longer in progress; answers cannot be written.`)
    this.name = 'EncounterClosedError'
  }
}

/** A form version already stored differs from the definition being saved under the same version. */
export class FormVersionDriftError extends Error {
  constructor(
    readonly formCode: string,
    readonly formVersion: string,
  ) {
    super(
      `Form ${formCode} v${formVersion} is already stored with a DIFFERENT definition. ` +
        `A version is immutable once responses reference it: bump the version instead.`,
    )
    this.name = 'FormVersionDriftError'
  }
}

/**
 * Stores this definition at this version, once, and returns it. Fails closed on drift: a version
 * already stored with different bytes is refused rather than silently reinterpreted — a stored
 * response's `formVersion` must keep meaning one definition.
 */
export async function ensureFormDefinitionSnapshot(
  db: KenelafiaDB,
  repos: Repositories,
  def: FormDefinition,
  ctx: WriteContext,
): Promise<FormDefinitionEntity> {
  assertPermissionForContext(ctx, 'clinical:write')
  // `code` and `formVersion` are clearKeys: this reads the raw row (no decryption), the same pair
  // the `&[code+formVersion]` unique index is built on.
  const existingRow = await db.formDefinitions
    .where('[code+formVersion]')
    .equals([def.code, def.version])
    .first()
  if (existingRow) {
    const existing = await repos.formDefinitions.get(existingRow.id)
    if (!existing) throw new FormVersionDriftError(def.code, def.version)
    if (canonicalBytes(existing.definition) !== canonicalBytes(def)) {
      throw new FormVersionDriftError(def.code, def.version)
    }
    return existing
  }
  return repos.formDefinitions.create(
    {
      code: def.code,
      formVersion: def.version,
      status: 'active',
      definition: def,
    },
    ctx,
  )
}

/** The response already recorded for this visit and this form, if any. */
export async function findFormResponse(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  formCode: string,
): Promise<FormResponse | undefined> {
  // `encounterId` and `formCode` are clearKeys → both filters run on the raw row, before hydration.
  const rows = await db.formResponses
    .where('encounterId')
    .equals(encounterId)
    .filter((r) => r.deletedAt == null && r.formCode === formCode)
    .toArray()
  const first = rows[0]
  return first ? await repos.formResponses.get(first.id) : undefined
}

/** The visit's response to one form is read and written by one call at a time. */
const responseTurn = (encounterId: string, formCode: string) =>
  `form-response:${encounterId}:${formCode}`

/**
 * The response a form opens on. It waits for a draft still being written: the form of this visit may
 * have been left an instant ago, and what was typed in it last must show here.
 */
export function openFormResponse(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  formCode: string,
): Promise<FormResponse | undefined> {
  return inTurn(responseTurn(encounterId, formCode), () =>
    findFormResponse(db, repos, encounterId, formCode),
  )
}

export interface SaveFilledFormInput {
  /** The definition as rendered. Its `version` is what gets frozen onto the response. */
  formDef: FormDefinition
  patientId: string
  encounterId: string
  pregnancyId?: string
  /** Enterable answers keyed by `linkId` — what the human typed, derived values excluded. */
  answers: FormAnswers
  /** Everything the engine resolved as answered, derived values included. */
  answered: readonly AnsweredConcept[]
  /** Clinical time stamped on each observation (the visit's start). */
  effectiveDateTime: string
  /** Provenance of the values the system filled at closing time, keyed by `conceptCode`. */
  suggested?: ReadonlyMap<string, DerivationProvenance>
  /** How to stamp a derived value whose recipe the caller did not supply explicitly. */
  derivationProvenance: (rule: string) => DerivationProvenance
  status: 'in-progress' | 'completed'
  /** The visit as it was when the form opened. Absent: the form opened on the record as it is now. */
  opened?: OpenedVisit
}

/** What a visit's record holds for a form: its observations by concept, its answers by question. */
export interface VisitRecord {
  readonly concepts: Values
  readonly answers: Values
}

/** A visit as it was when a form opened on it: what it held, and what the form showed. */
export interface OpenedVisit {
  readonly concepts: Opened
  readonly answers: Opened
}

export async function readVisitRecord(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  formCode: string,
): Promise<VisitRecord> {
  const observations = await encounterObservations(db, repos, encounterId)
  const response = await findFormResponse(db, repos, encounterId, formCode)
  return {
    concepts: Object.fromEntries(observations.map((o) => [o.conceptCode, o.value])),
    answers: response?.answers ?? NOTHING,
  }
}

export interface SaveFilledFormResult {
  response: FormResponse
  definition: FormDefinitionEntity
  observations: Observation[]
  /**
   * Observations left alone because the current definition no longer asks for their concept, so a
   * caller can report "N values from an older version were preserved" and tests can assert it.
   */
  preserved: Observation[]
  /** `scope: 'patient'` concepts not written because the record already holds that value. */
  unchangedPatientFacts: string[]
}

/** Refuse a write once the visit is finished or cancelled (or missing). */
async function assertEncounterInProgress(repos: Repositories, encounterId: string): Promise<void> {
  const encounter = await repos.encounters.get(encounterId)
  if (encounter?.status !== 'in-progress') {
    throw new EncounterClosedError(encounterId)
  }
}

/**
 * Writes a filled form: definition snapshot, response, observations with provenance.
 *
 * Order matters, since each write is its own transaction and a power cut can fall between two. The
 * definition is frozen first: it is the only step that can refuse (drift). The response is written
 * next with every answer, still in progress, so that a cut leaves a draft the form resumes. The
 * observations are written before stale ones are cleared, and the response is marked completed
 * last: a completed response is not resumed, so it must not exist before the facts it closes.
 * Saving again after a cut writes only what is missing.
 */
export function saveFilledForm(
  db: KenelafiaDB,
  repos: Repositories,
  input: SaveFilledFormInput,
  ctx: WriteContext,
): Promise<SaveFilledFormResult> {
  return inTurn(responseTurn(input.encounterId, input.formDef.code), () =>
    writeFilledForm(db, repos, input, ctx),
  )
}

async function writeFilledForm(
  db: KenelafiaDB,
  repos: Repositories,
  input: SaveFilledFormInput,
  ctx: WriteContext,
): Promise<SaveFilledFormResult> {
  assertPermissionForContext(ctx, 'clinical:write')
  await assertEncounterInProgress(repos, input.encounterId)
  const { formDef } = input
  const definition = await ensureFormDefinitionSnapshot(db, repos, formDef, ctx)

  const previous = await findFormResponse(db, repos, input.encounterId, formDef.code)
  const record = await readVisitRecord(db, repos, input.encounterId, formDef.code)
  const answeredValues = Object.fromEntries(input.answered.map((a) => [a.conceptCode, a.value]))
  const kept = input.opened
    ? keptFromRecord(input.opened.concepts, record.concepts, answeredValues)
    : new Set<string>()
  const responseFields = {
    patientId: input.patientId,
    encounterId: input.encounterId,
    pregnancyId: input.pregnancyId,
    formCode: formDef.code,
    formVersion: formDef.version,
    status: 'in-progress' as const,
    answers: (input.opened
      ? mergeWithRecord(input.opened.answers, record.answers, input.answers)
      : input.answers) as FormAnswers,
  }
  const draft = previous
    ? await repos.formResponses.update(previous.id, responseFields, ctx)
    : await repos.formResponses.create(responseFields, ctx)

  const observations: Observation[] = []
  const unchangedPatientFacts: string[] = []
  for (const a of input.answered) {
    if (kept.has(a.conceptCode)) continue
    if (await isUnchangedPatientFact(db, repos, input, a)) {
      unchangedPatientFacts.push(a.conceptCode)
      continue
    }
    const suggestedProvenance = input.suggested?.get(a.conceptCode)
    const derived = a.derived || suggestedProvenance != null
    observations.push(
      await saveObservation(
        db,
        repos,
        {
          encounterId: input.encounterId,
          patientId: input.patientId,
          pregnancyId: input.pregnancyId,
          conceptCode: a.conceptCode,
          value: a.value as ObservationValue,
          effectiveDateTime: input.effectiveDateTime,
          derived,
          derivedFrom: derived
            ? (suggestedProvenance ?? input.derivationProvenance(a.rule ?? a.conceptCode))
            : undefined,
          sourceForm: { formCode: formDef.code, linkId: a.linkId },
        },
        ctx,
      ),
    )
  }

  const preserved = await clearStaleAnswers(db, repos, input, kept, ctx)
  const response =
    input.status === 'completed'
      ? await repos.formResponses.update(draft.id, { status: 'completed' }, ctx)
      : draft
  return { response, definition, observations, preserved, unchangedPatientFacts }
}

export interface SaveFormDraftInput {
  formDef: FormDefinition
  patientId: string
  encounterId: string
  pregnancyId?: string
  /** Enterable answers keyed by `linkId`, as `enteredAnswers` gives them. */
  answers: FormAnswers
  /** The answers as they were when the form opened. Absent: they are stored as they are. */
  opened?: Opened
}

/**
 * Keeps a consultation as it is being typed: the answers become the visit's in-progress response,
 * sealed and synced like a save, so a power cut or a closed tab loses nothing. No observation is
 * written — facts enter the record only when the clinician saves.
 *
 * Returns `null`, writing nothing, once the visit's response is completed, since only a deliberate
 * save may change a closed visit; also writes nothing when the answers didn't change.
 */
export function saveFormDraft(
  db: KenelafiaDB,
  repos: Repositories,
  input: SaveFormDraftInput,
  ctx: WriteContext,
): Promise<FormResponse | null> {
  return inTurn(responseTurn(input.encounterId, input.formDef.code), () =>
    writeFormDraft(db, repos, input, ctx),
  )
}

async function writeFormDraft(
  db: KenelafiaDB,
  repos: Repositories,
  input: SaveFormDraftInput,
  ctx: WriteContext,
): Promise<FormResponse | null> {
  assertPermissionForContext(ctx, 'clinical:write')
  const previous = await findFormResponse(db, repos, input.encounterId, input.formDef.code)
  if (previous?.status === 'completed') return null
  // A closed visit: same quiet no-op as a completed response — background draft must not throw.
  const encounter = await repos.encounters.get(input.encounterId)
  if (encounter?.status !== 'in-progress') return null
  const answers = (
    input.opened
      ? mergeWithRecord(input.opened, previous?.answers ?? NOTHING, input.answers)
      : input.answers
  ) as FormAnswers
  if (previous && sameValue(previous.answers ?? NOTHING, answers)) return previous
  // The response names a form version; that version is frozen before anything refers to it.
  await ensureFormDefinitionSnapshot(db, repos, input.formDef, ctx)
  const fields = {
    patientId: input.patientId,
    encounterId: input.encounterId,
    pregnancyId: input.pregnancyId,
    formCode: input.formDef.code,
    formVersion: input.formDef.version,
    status: 'in-progress' as const,
    answers,
  }
  return previous
    ? repos.formResponses.update(previous.id, fields, ctx)
    : repos.formResponses.create(fields, ctx)
}

/**
 * Is this a `patient`-scoped fact the record already holds, identically? Only then is skipping
 * the write correct — a new or changed value is a real fact, and the observation series stays the
 * audit trail of what was believed when.
 *
 * The lookup excludes the current encounter: including it would compare against the value this
 * same save just wrote, so whether a re-save skips would depend on how many times the clinician
 * pressed save rather than on the patient.
 */
async function isUnchangedPatientFact(
  db: KenelafiaDB,
  repos: Repositories,
  input: SaveFilledFormInput,
  a: AnsweredConcept,
): Promise<boolean> {
  if (a.scope !== 'patient') return false
  const known = await latestObservationValue(
    db,
    repos,
    input.patientId,
    a.conceptCode,
    input.encounterId,
  )
  if (known === undefined) return false
  return sameObservationValue(known as ObservationValue, a.value as ObservationValue)
}

/**
 * Voids the observations this form no longer holds a value for, and only those: an observation is
 * cleared when the current definition still asks for its concept (otherwise it's data from an
 * older version, not something the user blanked), this form owns it (an observation stamped
 * with another form's `sourceForm` belongs to that form), and no colleague has recorded it since
 * the form opened (`kept`): the form never showed it, so nobody blanked it.
 */
async function clearStaleAnswers(
  db: KenelafiaDB,
  repos: Repositories,
  input: SaveFilledFormInput,
  kept: ReadonlySet<string>,
  ctx: WriteContext,
): Promise<Observation[]> {
  const asksFor = new Set(
    flattenFields(input.formDef)
      .map((f) => f.conceptCode)
      .filter((c): c is string => c != null),
  )
  const answeredNow = new Set(input.answered.map((a) => a.conceptCode))
  const preserved: Observation[] = []
  for (const o of await encounterObservations(db, repos, input.encounterId)) {
    if (answeredNow.has(o.conceptCode)) continue
    const ownedByAnotherForm = o.sourceForm != null && o.sourceForm.formCode !== input.formDef.code
    if (ownedByAnotherForm) continue
    if (!asksFor.has(o.conceptCode)) {
      preserved.push(o)
      continue
    }
    if (kept.has(o.conceptCode)) continue
    await clearObservation(db, repos, input.encounterId, o.conceptCode, ctx)
  }
  return preserved
}
