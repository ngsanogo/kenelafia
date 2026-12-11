import type { ProgramDef, ProgramWorkflowDef } from './programs'
import type { Observation, ProgramEnrollment, ProgramStateTransition } from './entities'

/**
 * Longitudinal pathway: derive current state / history from transitions (moves, never intervals).
 * One open state per workflow and no overlaps are properties of the derivation. Concurrent writes
 * both survive; ties break on `updatedAtHlc` (shared `effectiveAt` is allowed).
 */

export interface StateInterval {
  stateCode: string
  from: string
  /** Absent = still current. */
  to?: string
  transitionId: string
}

export interface CurrentState {
  workflowCode: string
  stateCode: string
  since: string
  /** True when the catalogue marks this state terminal. */
  terminal: boolean
}

function chronological(a: ProgramStateTransition, b: ProgramStateTransition): number {
  if (a.effectiveAt !== b.effectiveAt) return a.effectiveAt.localeCompare(b.effectiveAt)
  return a.updatedAtHlc.localeCompare(b.updatedAtHlc)
}

/** Live transitions of one enrolment, oldest first. Tombstones are excluded. */
export function orderedTransitions(
  transitions: readonly ProgramStateTransition[],
  enrollmentId: string,
): ProgramStateTransition[] {
  return transitions.filter((t) => t.enrollmentId === enrollmentId && t.del !== 1).sort(chronological)
}

/**
 * History of one workflow as closed intervals plus at most one open tail. Consecutive same-state
 * transitions collapse into one episode.
 */
export function stateHistory(
  transitions: readonly ProgramStateTransition[],
  enrollmentId: string,
  workflowCode: string,
): StateInterval[] {
  const moves = orderedTransitions(transitions, enrollmentId).filter(
    (t) => t.workflowCode === workflowCode,
  )
  const out: StateInterval[] = []
  for (const move of moves) {
    const last = out.at(-1)
    if (last?.stateCode === move.stateCode) continue // same state re-affirmed → one episode
    if (last) last.to = move.effectiveAt
    out.push({ stateCode: move.stateCode, from: move.effectiveAt, transitionId: move.id })
  }
  return out
}

/**
 * Current state of every workflow. No transitions yet → initial state dated at enrolment.
 * Catalogue-driven, so a newly added workflow appears for existing enrolments.
 */
export function currentStates(
  program: ProgramDef,
  enrollment: ProgramEnrollment,
  transitions: readonly ProgramStateTransition[],
): CurrentState[] {
  return (program.workflows ?? []).map((workflow) => {
    const history = stateHistory(transitions, enrollment.id, workflow.code)
    const last = history.at(-1)
    const stateCode = last?.stateCode ?? initialStateOf(workflow)
    return {
      workflowCode: workflow.code,
      stateCode,
      since: last?.from ?? enrollment.enrolledAt,
      terminal: workflow.states.some((s) => s.code === stateCode && s.terminal === true),
    }
  })
}

/**
 * Initial state of a workflow; falls back to the first declared state (catalogue is validated
 * separately — do not throw here over a content-pack defect).
 */
export function initialStateOf(workflow: ProgramWorkflowDef): string {
  return (workflow.states.find((s) => s.initial) ?? workflow.states[0])?.code ?? ''
}

/** Is this enrolment still open? */
export function isActiveEnrollment(enrollment: ProgramEnrollment): boolean {
  return enrollment.del !== 1 && enrollment.exitedAt == null
}

// --- Catalogue validation --------------------------------------------------------------------

export interface PathwayProblem {
  programId: string
  message: string
}

/**
 * Validate pathway declarations against themselves and the signed pack (build-time sweep).
 * `knownConcept` / `knownAnswer` are injected so this module stays free of the clinical registry.
 */
export function validateProgramPathways(
  programs: readonly ProgramDef[],
  knownConcept: (code: string) => boolean,
  knownAnswer: (conceptCode: string, answerCode: string) => boolean,
): PathwayProblem[] {
  const problems: PathwayProblem[] = []
  const fail = (programId: string, message: string) => problems.push({ programId, message })

  for (const program of programs) {
    const workflows = program.workflows ?? []
    const byCode = new Map<string, ProgramWorkflowDef>()

    for (const workflow of workflows) {
      if (byCode.has(workflow.code)) fail(program.id, `duplicate workflow: ${workflow.code}`)
      byCode.set(workflow.code, workflow)

      const initial = workflow.states.filter((s) => s.initial)
      if (initial.length !== 1) {
        fail(
          program.id,
          `workflow ${workflow.code}: expected exactly 1 initial state, found ${initial.length}`,
        )
      }
      if (initial[0]?.terminal === true) {
        fail(program.id, `workflow ${workflow.code}: initial state is also terminal`)
      }
      const seen = new Set<string>()
      for (const state of workflow.states) {
        if (seen.has(state.code)) {
          fail(program.id, `workflow ${workflow.code}: duplicate state ${state.code}`)
        }
        seen.add(state.code)
      }
      if (workflow.states.length < 2) {
        fail(program.id, `workflow ${workflow.code}: a single-state workflow follows nothing`)
      }
    }

    for (const rule of program.transitionRules ?? []) {
      if (rule.trigger === 'coded-answer') {
        if (!knownConcept(rule.whenConcept)) {
          fail(program.id, `rule ${rule.code}: unknown concept ${rule.whenConcept}`)
        } else if (!knownAnswer(rule.whenConcept, rule.whenValue)) {
          fail(program.id, `rule ${rule.code}: ${rule.whenConcept} has no answer ${rule.whenValue}`)
        }
      }
      if (rule.trigger === 'inactivity' && !(rule.afterDays > 0)) {
        // Zero/negative afterDays would mark "lost to follow-up" on the visit day itself.
        fail(program.id, `rule ${rule.code}: afterDays must be > 0`)
      }
      const workflow = byCode.get(rule.workflowCode)
      if (!workflow) {
        fail(program.id, `rule ${rule.code}: unknown workflow ${rule.workflowCode}`)
        continue
      }
      if (!workflow.states.some((s) => s.code === rule.toState)) {
        fail(program.id, `rule ${rule.code}: workflow ${rule.workflowCode} has no state ${rule.toState}`)
      }
      for (const from of rule.fromStates ?? []) {
        if (!workflow.states.some((s) => s.code === from)) {
          fail(
            program.id,
            `rule ${rule.code}: workflow ${rule.workflowCode} has no state ${from} (fromStates)`,
          )
        }
      }
      if (rule.fromStates?.includes(rule.toState) === true) {
        // Self-transition is a no-op in `recordTransition` — a rule declaring it is dead weight.
        fail(program.id, `rule ${rule.code}: fromStates includes its own toState`)
      }
    }
  }
  return problems
}

// --- Data defects ----------------------------------------------------------------------------

export type TransitionDefectKind =
  'unknown-workflow' | 'unknown-state' | 'after-terminal' | 'before-enrollment'

export interface TransitionDefect {
  kind: TransitionDefectKind
  transitionId: string
  workflowCode: string
}

/**
 * Structural defects in recorded transitions — reported, never thrown (bad rows must still render).
 * `after-terminal` means a move after a terminal state (often concurrent workstation disagreement).
 */
export function transitionDefects(
  program: ProgramDef,
  enrollment: ProgramEnrollment,
  transitions: readonly ProgramStateTransition[],
): TransitionDefect[] {
  const workflows = new Map((program.workflows ?? []).map((w) => [w.code, w]))
  const defects: TransitionDefect[] = []
  const terminalSeen = new Set<string>()

  for (const t of orderedTransitions(transitions, enrollment.id)) {
    const workflow = workflows.get(t.workflowCode)
    if (!workflow) {
      defects.push({ kind: 'unknown-workflow', transitionId: t.id, workflowCode: t.workflowCode })
      continue
    }
    const state = workflow.states.find((s) => s.code === t.stateCode)
    if (!state) {
      defects.push({ kind: 'unknown-state', transitionId: t.id, workflowCode: t.workflowCode })
      continue
    }
    if (terminalSeen.has(t.workflowCode)) {
      defects.push({ kind: 'after-terminal', transitionId: t.id, workflowCode: t.workflowCode })
    }
    if (state.terminal === true) terminalSeen.add(t.workflowCode)
    if (t.effectiveAt < enrollment.enrolledAt) {
      defects.push({ kind: 'before-enrollment', transitionId: t.id, workflowCode: t.workflowCode })
    }
  }
  return defects
}

// --- Declarative rules -----------------------------------------------------------------------

export interface ProposedTransition {
  workflowCode: string
  stateCode: string
  ruleCode: string
  /** Observation that fired the rule, when one did. Absent for time- or visit-driven rules. */
  observationId?: string
}

/** Rule evaluation inputs. Time-dependent values are passed in — never an ambient clock. */
export interface PathwayContext {
  /** Observations of the visit being closed. Empty for a periodic sweep. */
  observations?: readonly Observation[]
  /** A consultation was just completed. Drives `visit-completed` rules. */
  visitCompleted?: boolean
  /** Instant the evaluation speaks about — "now" for a live save, a chosen date for a sweep. */
  at: string
  /** Last visit on record. Drives `inactivity`; absent means never seen since enrolment. */
  lastVisitAt?: string
}

/** Whole days between two ISO instants, floored. Negative when `to` precedes `from`. */
function daysBetween(from: string, to: string): number {
  const ms = Date.parse(to) - Date.parse(from)
  return Number.isNaN(ms) ? Number.NaN : Math.floor(ms / 86_400_000)
}

/**
 * Which catalogue rules fire — proposes only; the written row carries `ruleCode`. Guards: skip if
 * already in `toState`, never restart a terminal workflow, honour `fromStates` for monotonic
 * ladders. At most one proposal per workflow (catalogue rule order breaks ties).
 */
export function proposedTransitions(
  program: ProgramDef,
  context: PathwayContext,
  current: readonly CurrentState[],
): ProposedTransition[] {
  const stateOf = new Map(current.map((c) => [c.workflowCode, c.stateCode]))
  const terminal = new Set(current.filter((c) => c.terminal).map((c) => c.workflowCode))
  const observations = context.observations ?? []
  const out: ProposedTransition[] = []

  for (const rule of program.transitionRules ?? []) {
    if (terminal.has(rule.workflowCode)) continue
    const here = stateOf.get(rule.workflowCode)
    if (here === rule.toState) continue
    if (rule.fromStates != null && (here == null || !rule.fromStates.includes(here))) continue

    if (rule.trigger === 'coded-answer') {
      const hit = observations.find(
        (o) =>
          o.del !== 1 &&
          o.conceptCode === rule.whenConcept &&
          o.status !== 'entered-in-error' &&
          (Array.isArray(o.value) ? o.value.includes(rule.whenValue) : o.value === rule.whenValue),
      )
      if (hit) {
        out.push({
          workflowCode: rule.workflowCode,
          stateCode: rule.toState,
          ruleCode: rule.code,
          observationId: hit.id,
        })
      }
      continue
    }

    if (rule.trigger === 'visit-completed') {
      if (context.visitCompleted === true) {
        out.push({ workflowCode: rule.workflowCode, stateCode: rule.toState, ruleCode: rule.code })
      }
      continue
    }

    // Without a recorded visit, inactivity has no clock — stay silent.
    if (context.lastVisitAt == null) continue
    const idle = daysBetween(context.lastVisitAt, context.at)
    if (Number.isFinite(idle) && idle >= rule.afterDays) {
      out.push({ workflowCode: rule.workflowCode, stateCode: rule.toState, ruleCode: rule.code })
    }
  }

  const seen = new Set<string>()
  return out.filter((p) => !seen.has(p.workflowCode) && seen.add(p.workflowCode))
}
