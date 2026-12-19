import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Observation, ProgramEnrollment, ProgramStateTransition } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso, todayLocalIso } from '@/core/clock'
import { getProgram } from '@/clinical/catalog'
import { mergedAliasIds } from './patients'
import { encounterObservations, listEncounters } from './clinical'
import {
  currentStates,
  isActiveEnrollment,
  proposedTransitions,
  type CurrentState,
} from '@kenelafia/domain/programPathway'

/**
 * Longitudinal programmes — enrol a patient, move a workflow, read where they stand.
 *
 * The domain module derives; this layer is the only thing allowed to write. Two rules it enforces
 * that the pure functions cannot:
 *
 *  - **One active enrolment per (patient, programme, subject).** Enrolling twice in ANC for the same
 *    pregnancy would split one follow-up into two half-empty ones, each looking incomplete. Checked
 *    on read-before-write, which is racy across workstations by construction — `duplicateEnrollments`
 *    is the repair path, not a lock that cannot exist offline.
 *  - **No transition on a closed enrolment.** Once exited, the pathway is history.
 */

export interface EnrollInput {
  patientId: string
  programId: string
  /** The clinical subject the enrolment follows — the pregnancy id, for ANC. */
  subjectId?: string
  enrolledAt?: string
}

/**
 * Enrol a patient, or return the enrolment that already exists.
 *
 * Idempotent on purpose: the caller is usually a screen that opens an ANC file, and a midwife who
 * taps twice must not create two pathways. Returning the existing row is the behaviour a caller
 * wants in every case where it would otherwise have to check first and then race anyway.
 */
export async function enrollPatient(
  db: KenelafiaDB,
  repos: Repositories,
  input: EnrollInput,
  ctx: WriteContext,
): Promise<ProgramEnrollment> {
  assertPermissionForContext(ctx, 'clinical:write')
  if (!getProgram(input.programId)) {
    throw new Error(`Unknown programme: ${input.programId}`)
  }
  const existing = await findActiveEnrollment(
    db,
    repos,
    input.patientId,
    input.programId,
    input.subjectId,
  )
  if (existing) return existing

  return repos.programEnrollments.create(
    {
      patientId: input.patientId,
      programId: input.programId,
      subjectId: input.subjectId,
      enrolledAt: input.enrolledAt ?? todayLocalIso(),
    },
    ctx,
  )
}

/**
 * A row read straight from a Dexie index is sealed. `enrollmentId`, `patientId`, `programId`,
 * `subjectId` and the dates are clearKeys and can be filtered on raw; `workflowCode`, `stateCode`,
 * `reason` and `outcome` live in the envelope and read as `undefined` until hydrated. `stateHistory`
 * filters on `workflowCode`, so unhydrated rows would silently yield an empty history. Index for the
 * skeleton, hydrate before deriving.
 */
async function hydrateEnrollments(
  repos: Repositories,
  raw: readonly ProgramEnrollment[],
): Promise<ProgramEnrollment[]> {
  return repos.programEnrollments.hydrateRows(raw)
}

async function hydrateTransitions(
  repos: Repositories,
  raw: readonly ProgramStateTransition[],
): Promise<ProgramStateTransition[]> {
  return repos.programStateTransitions.hydrateRows(raw)
}

/**
 * Raw enrolment rows for a patient, widened over merged aliases.
 *
 * `[del+patientId]` alone reads only the survivor's own rows. After a record merge, everything
 * captured under the record that was merged away would silently vanish — half a pathway, with no
 * error and nothing on screen to suggest anything is missing. `observationSeries` widens the same
 * way, and an architectural sweep (`patientQueryWidening.test.ts`) fails the build for any file
 * that forgets to.
 *
 * Rows stay sealed here: `programId`, `subjectId` and the dates are clearKeys, so callers that only
 * need to match pay no crypto. Hydration is the caller's explicit next step.
 */
async function enrollmentRows(db: KenelafiaDB, patientId: string): Promise<ProgramEnrollment[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  return (
    await Promise.all(
      aliasIds.map((id) => db.programEnrollments.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
}

/** The open enrolment for this patient + programme (+ subject), if any. Hydrated. */
export async function findActiveEnrollment(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  programId: string,
  subjectId?: string,
): Promise<ProgramEnrollment | undefined> {
  const hit = (await enrollmentRows(db, patientId))
    .filter(isActiveEnrollment)
    .filter((e) => e.programId === programId)
    .find((e) => (subjectId == null ? e.subjectId == null : e.subjectId === subjectId))
  return hit ? repos.programEnrollments.get(hit.id) : undefined
}

/** Every enrolment of a patient, open or closed — the pathway column of a dossier. Hydrated. */
export async function listEnrollments(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<ProgramEnrollment[]> {
  return hydrateEnrollments(repos, await enrollmentRows(db, patientId))
}

/**
 * Active enrolments for one programme across the facility — the Accueil lost-to-follow-up sweep.
 *
 * Uses the cleartext `[del+programId]` index so a home-screen refresh does not walk every enrolment
 * of every programme. Hydrated: `exitedAt` is a clearKey, but callers then need sealed fields when
 * deriving current states through transitions.
 */
export async function listActiveEnrollmentsByProgram(
  db: KenelafiaDB,
  repos: Repositories,
  programId: string,
): Promise<ProgramEnrollment[]> {
  const raw = await db.programEnrollments.where('[del+programId]').equals([0, programId]).toArray()
  return (await hydrateEnrollments(repos, raw)).filter(isActiveEnrollment)
}

/**
 * Live transitions of one enrolment, hydrated. Ordering belongs to the domain, not to IndexedDB.
 *
 * Hydration is not optional here: `workflowCode` and `stateCode` are sealed, and the derivation
 * keys off both.
 */
export async function listTransitions(
  db: KenelafiaDB,
  repos: Repositories,
  enrollmentId: string,
): Promise<ProgramStateTransition[]> {
  const raw = await db.programStateTransitions
    .where('[del+enrollmentId]')
    .equals([0, enrollmentId])
    .toArray()
  return hydrateTransitions(repos, raw)
}

export interface RecordTransitionInput {
  enrollmentId: string
  workflowCode: string
  stateCode: string
  effectiveAt?: string
  encounterId?: string
  reason?: string
  /** Set when a catalogue rule proposed the move rather than a clinician choosing it. */
  ruleCode?: string
}

/**
 * Move one workflow to one state. Append-only — nothing existing is rewritten.
 *
 * Validates against the catalogue, not against previous rows: an unknown workflow or state is a
 * caller bug and must fail loudly, whereas the ordering invariants ("one open state", "no overlap")
 * are properties of the derivation and cannot be violated by any write.
 *
 * A transition to the state the workflow is already in is refused rather than stored. It would be a
 * no-op that `stateHistory` then collapses, and its only visible effect would be to push "since"
 * forward — turning "high risk since 12 March" into "high risk since today", which is precisely the
 * fact a clinician reads off the screen.
 */
export async function recordTransition(
  db: KenelafiaDB,
  repos: Repositories,
  input: RecordTransitionInput,
  ctx: WriteContext,
): Promise<ProgramStateTransition | null> {
  assertPermissionForContext(ctx, 'clinical:write')

  const enrollment = await db.programEnrollments.get(input.enrollmentId)
  if (!enrollment || enrollment.del === 1) {
    throw new Error(`Unknown enrolment: ${input.enrollmentId}`)
  }
  if (!isActiveEnrollment(enrollment)) {
    throw new Error('Enrolment is closed: its pathway is history and takes no further transition.')
  }

  const program = getProgram(enrollment.programId)
  if (!program) throw new Error(`Unknown programme: ${enrollment.programId}`)
  const workflow = program.workflows?.find((w) => w.code === input.workflowCode)
  if (!workflow) {
    throw new Error(`Programme ${enrollment.programId} has no workflow ${input.workflowCode}`)
  }
  if (!workflow.states.some((s) => s.code === input.stateCode)) {
    throw new Error(`Workflow ${input.workflowCode} has no state ${input.stateCode}`)
  }

  const transitions = await listTransitions(db, repos, enrollment.id)
  const here = currentStates(program, enrollment, transitions).find(
    (s) => s.workflowCode === input.workflowCode,
  )
  if (here?.stateCode === input.stateCode) return null // already there — see doc above

  return repos.programStateTransitions.create(
    {
      enrollmentId: enrollment.id,
      patientId: enrollment.patientId,
      workflowCode: input.workflowCode,
      stateCode: input.stateCode,
      effectiveAt: input.effectiveAt ?? nowIso(),
      encounterId: input.encounterId,
      reason: input.reason,
      ruleCode: input.ruleCode,
    },
    ctx,
  )
}

/** Close an enrolment. The pathway becomes history; no transition follows. */
export async function exitEnrollment(
  db: KenelafiaDB,
  repos: Repositories,
  enrollmentId: string,
  outcome: string,
  ctx: WriteContext,
  exitedAt?: string,
): Promise<ProgramEnrollment> {
  assertPermissionForContext(ctx, 'clinical:write')
  const enrollment = await db.programEnrollments.get(enrollmentId)
  if (!enrollment || enrollment.del === 1) throw new Error(`Unknown enrolment: ${enrollmentId}`)
  return repos.programEnrollments.update(
    enrollmentId,
    { exitedAt: exitedAt ?? todayLocalIso(), outcome },
    ctx,
  )
}

/**
 * Why an ANC pathway is being closed — maps onto the `suivi` terminal states.
 *
 * Closing pregnancy / recording a delivery must close the enrolment too: Accueil's lost-to-follow-up
 * sweep only sees active enrolments, and a delivered woman still marked `suivie` would be chased as
 * lost after sixty quiet days.
 */
export type CpnPathwayCloseKind = 'delivered' | 'aborted' | 'unknown'

export interface CloseCpnPathwayResult {
  transitions: ProgramStateTransition[]
  exited: ProgramEnrollment[]
}

function cpnTerminalFor(kind: CpnPathwayCloseKind): {
  stateCode: string
  outcome: string
} {
  if (kind === 'delivered') return { stateCode: 'accouchee', outcome: 'ACCOUCHEMENT' }
  if (kind === 'aborted') return { stateCode: 'grossesse-interrompue', outcome: 'GROSSESSE_INTERROMPUE' }
  return { stateCode: 'grossesse-interrompue', outcome: 'ISSUE_INCONNUE' }
}

/**
 * Close every open CPN enrolment that belongs to this pregnancy.
 *
 * Matches `subjectId === pregnancyId`, and also enrolments with no subject (legacy / tests / a visit
 * that enrolled before a pregnancy id existed) so Accueil cannot keep chasing a woman whose
 * pregnancy is already closed. Enrolments tied to a different pregnancy id are left alone.
 *
 * Writes the terminal `suivi` state first (while the enrolment is still open), then exits. Idempotent:
 * already-closed enrolments are skipped; a no-op transition does not block the exit.
 */
export async function closeCpnPathwayForPregnancy(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  pregnancyId: string,
  kind: CpnPathwayCloseKind,
  ctx: WriteContext,
  at?: string,
): Promise<CloseCpnPathwayResult> {
  assertPermissionForContext(ctx, 'clinical:write')
  const { stateCode, outcome } = cpnTerminalFor(kind)
  const effectiveAt = at ?? nowIso()
  const open = (await listEnrollments(db, repos, patientId))
    .filter(isActiveEnrollment)
    .filter((e) => e.programId === 'cpn')
    .filter((e) => e.subjectId == null || e.subjectId === pregnancyId)

  const transitions: ProgramStateTransition[] = []
  const exited: ProgramEnrollment[] = []
  for (const enrollment of open) {
    const row = await recordTransition(
      db,
      repos,
      {
        enrollmentId: enrollment.id,
        workflowCode: 'suivi',
        stateCode,
        effectiveAt,
        ruleCode: `close-cpn-${kind}`,
      },
      ctx,
    )
    if (row) transitions.push(row)
    exited.push(await exitEnrollment(db, repos, enrollment.id, outcome, ctx, effectiveAt.slice(0, 10)))
  }
  return { transitions, exited }
}

/** Where each workflow of an enrolment stands, read from storage. */
export async function readCurrentStates(
  db: KenelafiaDB,
  repos: Repositories,
  enrollment: ProgramEnrollment,
): Promise<CurrentState[]> {
  const program = getProgram(enrollment.programId)
  if (!program) return []
  return currentStates(program, enrollment, await listTransitions(db, repos, enrollment.id))
}

/**
 * Apply the catalogue's transition rules to the observations of a visit.
 *
 * Called after a form is saved. Returns what it wrote, so the caller can tell the clinician what the
 * system decided on their behalf — a state change nobody is told about is a state change nobody can
 * contest, and every written row carries `ruleCode` for exactly that reason.
 *
 * Failure here must not lose the visit: the observations are already committed, and a rule engine
 * throwing on a malformed catalogue entry would roll back nothing but would surface as a save error.
 * Rule application is best-effort by design; `validateProgramPathways` is what makes the catalogue
 * trustworthy, at build time.
 */
export async function applyTransitionRules(
  db: KenelafiaDB,
  repos: Repositories,
  enrollment: ProgramEnrollment,
  observations: readonly Observation[],
  ctx: WriteContext,
  encounterId?: string,
): Promise<ProgramStateTransition[]> {
  const program = getProgram(enrollment.programId)
  if (!program || !isActiveEnrollment(enrollment)) return []

  const here = currentStates(program, enrollment, await listTransitions(db, repos, enrollment.id))
  const at = nowIso()
  const proposals = proposedTransitions(
    program,
    // A closed consultation is the visit these rules speak about, so it is both the
    // `visit-completed` trigger and the point the inactivity clock restarts from.
    { observations, at, visitCompleted: true, lastVisitAt: at },
    here,
  )

  const written: ProgramStateTransition[] = []
  for (const p of proposals) {
    const row = await recordTransition(
      db,
      repos,
      {
        enrollmentId: enrollment.id,
        workflowCode: p.workflowCode,
        stateCode: p.stateCode,
        ruleCode: p.ruleCode,
        encounterId,
        effectiveAt: at,
      },
      ctx,
    )
    if (row) written.push(row)
  }
  return written
}

/**
 * Run every pathway rule the observations of a visit fire, across all of the patient's open
 * enrolments. The single integration point: called when a consultation closes.
 *
 * Driven by concept, not by form: a danger sign noted during a general-medicine consultation must
 * still move the ANC risk axis, since keying off the encounter's programme would need a mapping
 * from `Encounter.type` to `ProgramId` that does not exist.
 */
export async function applyPathwayRulesForVisit(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  encounterId: string,
  ctx: WriteContext,
): Promise<ProgramStateTransition[]> {
  const open = (await listEnrollments(db, repos, patientId)).filter(isActiveEnrollment)
  if (open.length === 0) return []

  const observations = await encounterObservations(db, repos, encounterId)
  if (observations.length === 0) return []

  const written: ProgramStateTransition[] = []
  for (const enrollment of open) {
    written.push(...(await applyTransitionRules(db, repos, enrollment, observations, ctx, encounterId)))
  }
  return written
}

/**
 * Fire the time-driven rules over one patient's open pathways — the lost-to-follow-up sweep.
 *
 * The only rule kind no write can ever carry: "lost to follow-up" is defined by nothing happening,
 * so a rule engine that only runs on save can never reach it. Without this caller the `inactivity`
 * trigger would be decoration.
 *
 * `at` is passed in, never read from an ambient clock, so the sweep is testable and so a batch run
 * can speak about a chosen date. `lastVisitAt` is the most recent visit on record, which is exactly
 * the fact the rule needs — and `listEncounters` already widens over merged aliases, so a woman
 * whose record was merged does not read as absent because her visits sit under the old id.
 *
 * Returns what it wrote so a caller can report it. Nothing is written for a patient with no visit
 * at all: an unmeasurable gap is not a fact.
 */
/** When a patient was last seen, for any visit: what the inactivity rule measures from. */
export async function lastVisitOf(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<string | undefined> {
  return (await listEncounters(db, repos, patientId))
    .map((e) => e.periodStart)
    .filter((d) => d != null)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .at(-1)
}

export async function sweepInactivePathways(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  at: string,
  ctx: WriteContext,
): Promise<ProgramStateTransition[]> {
  const open = (await listEnrollments(db, repos, patientId)).filter(isActiveEnrollment)
  if (open.length === 0) return []

  const written: ProgramStateTransition[] = []
  for (const enrollment of open) {
    const program = getProgram(enrollment.programId)
    if (!program) continue

    // Any visit counts, not only those tagged to this pregnancy.
    //
    // "Lost to follow-up" is a claim that the facility cannot reach her, and it exists to trigger
    // outreach. A woman seen last week for malaria is not unreachable; flagging her would send a
    // community health worker chasing someone who walked in on her own. The cost of the opposite
    // reading is a missed ANC contact, which the visit calendar already shows.
    // ⚠️ Recorded in docs/clinical-content-to-validate.md as a question for a clinician.
    const lastVisitAt = await lastVisitOf(db, repos, enrollment.patientId)
    if (lastVisitAt == null) continue

    const here = currentStates(program, enrollment, await listTransitions(db, repos, enrollment.id))
    for (const p of proposedTransitions(program, { at, lastVisitAt }, here)) {
      const row = await recordTransition(
        db,
        repos,
        {
          enrollmentId: enrollment.id,
          workflowCode: p.workflowCode,
          stateCode: p.stateCode,
          ruleCode: p.ruleCode,
          effectiveAt: at,
        },
        ctx,
      )
      if (row) written.push(row)
    }
  }
  return written
}

/**
 * Duplicate active enrolments for the same (patient, programme, subject) — the repair path.
 *
 * Two workstations enrolling the same woman while offline both win the merge: neither write
 * conflicts, and uniqueness is not something an offline-first store can enforce. Reporting the
 * duplicates is what makes them fixable; silently picking one would scatter a single follow-up
 * across two pathways, each looking half-empty.
 */
export async function duplicateEnrollments(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<ProgramEnrollment[][]> {
  const active = (await listEnrollments(db, repos, patientId)).filter(isActiveEnrollment)
  const groups = new Map<string, ProgramEnrollment[]>()
  for (const e of active) {
    // NUL as the field separator: it cannot occur in an id, so no pair of values can collide by
    // spelling the separator themselves. Written as the escape sequence, never as a raw byte — a
    // literal NUL in the source makes git and grep classify the whole file as binary, which silently
    // removes it from diffs in review and from every text search.
    const key = `${e.programId}\u0000${e.subjectId ?? ''}`
    const bucket = groups.get(key)
    if (bucket) bucket.push(e)
    else groups.set(key, [e])
  }
  return [...groups.values()].filter((g) => g.length > 1)
}
