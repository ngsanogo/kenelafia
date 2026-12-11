import type { FormDefinition } from './forms'
import type { AdministrativeGender } from './entities'
import { ageYears } from './birthDate'

/**
 * Stable identifier of a program / specialty configurable per site.
 *
 * Types only — programme DATA (forms, workflows, transition rules) stays in the signed
 * clinical pack (`apps/web/src/clinical/catalog.ts`).
 */
export type ProgramId = 'cpn' | 'vitals' | 'malaria' | 'general-medicine' | 'pediatrics' | 'surgery'

/** One state a workflow can be in. */
export interface ProgramStateDef {
  code: string
  frLabel: string
  /** Entry state — exactly one per workflow, assigned at enrolment. */
  initial?: boolean
  /** No transition may follow this one; the workflow is done. */
  terminal?: boolean
}

/**
 * One INDEPENDENT axis of a programme.
 *
 * The plural matters and is the whole point of the abstraction: an ANC enrolment advances on
 * follow-up status AND on risk level AND on IPT status, each on its own clock. Folding them into a
 * single `status` — which is what `Pregnancy.status` does today — forces a combinatorial explosion
 * of states ("followed-high-risk-IPT2") or, more commonly, silently drops the axes nobody had room
 * for.
 */
export interface ProgramWorkflowDef {
  code: string
  frLabel: string
  states: readonly ProgramStateDef[]
}

/**
 * What MOVES a workflow — the declarative half of the pathway.
 *
 * A protocol does not only react to answers. Three triggers cover what the ANC protocol actually
 * needs:
 *
 *  - `coded-answer` — a value recorded during the visit ("danger sign ⇒ high risk", "TPI-SP 2nd
 *    dose ⇒ two doses"). The original kind.
 *  - `visit-completed` — the fact that a consultation happened at all. "Enrolled" becomes
 *    "followed" at the first closed visit; no answer says that, the visit itself does.
 *  - `inactivity` — the ABSENCE of a visit for N days. Lost to follow-up is the one transition a
 *    clinic most needs and the only one nobody can record, because it is defined by nothing
 *    happening. A rule engine that only reacts to writes can never fire it.
 *
 * Protocols differ by country and get revised; as data in the SIGNED pack, a Burkinabè site can
 * carry a different rule from a Malian one without a release, and the rule that fired stays
 * provable after the fact (the pack is hashed).
 *
 * A rule PROPOSES; it never writes on its own. The resulting transition carries `ruleCode` so a
 * move the system suggested stays distinguishable from a move a clinician decided.
 */
interface TransitionRuleBase {
  code: string
  workflowCode: string
  toState: string
  /**
   * States from which this rule may fire. Absent = any non-terminal state.
   *
   * Load-bearing for ordered ladders: without it, "TPI-SP 1st dose" recorded at a late visit would
   * drag a woman already on her third dose back down to one.
   */
  fromStates?: readonly string[]
}

export interface CodedAnswerRule extends TransitionRuleBase {
  trigger: 'coded-answer'
  /** `ConceptDef.code` whose answer is watched. */
  whenConcept: string
  /** Answer code that fires the rule. For a multi-select concept, ANY match fires it. */
  whenValue: string
}

export interface VisitCompletedRule extends TransitionRuleBase {
  trigger: 'visit-completed'
}

export interface InactivityRule extends TransitionRuleBase {
  trigger: 'inactivity'
  /** Days without a visit after which the rule fires, counted from the last one. */
  afterDays: number
}

export type ProgramTransitionRule = CodedAnswerRule | VisitCompletedRule | InactivityRule

export interface ProgramDef {
  id: ProgramId
  specialty: string
  frLabel: string
  frDescription: string
  form: FormDefinition
  /** Requires an ongoing pregnancy (CPN only). */
  requiresPregnancy?: boolean
  /** Who the programme is offered to. Absent: everyone. */
  eligibility?: Eligibility
  /** Enabled by default at enrollment. */
  defaultEnabled: boolean
  /**
   * The PATHWAY, when the programme is longitudinal. Absent for a one-shot consultation form
   * (vitals, general medicine): those have nothing to follow between visits, and inventing an
   * enrolment for them would be ceremony with no reader.
   */
  workflows?: readonly ProgramWorkflowDef[]
  /** Declarative moves driven by coded answers. */
  transitionRules?: readonly ProgramTransitionRule[]
}

/**
 * Who a programme — or one answer of a form — is offered to.
 *
 * Without it, the chart would list every enabled programme for every patient — antenatal care
 * offered to a man, paediatrics offered to an adult. ⛔ §7 — the age limits are data of the signed
 * pack (`apps/web/src/clinical/catalog.ts`), proposals awaiting a clinician
 * (`docs/clinical-content-to-validate.md` §9).
 */
export interface Eligibility {
  /**
   * The administrative sex it is for. A patient recorded with the OTHER sex is not offered it; a
   * patient recorded `other` or `unknown` is — an unknown sex must never hide care.
   */
  sex?: 'female' | 'male'
  /** Youngest age, in completed years. */
  minAgeYears?: number
  /** Oldest age, in completed years (inclusive). */
  maxAgeYears?: number
}

/** The patient facts eligibility reads. A birth date of `''` or an unparseable one is unknown. */
export interface EligibilitySubject {
  gender?: AdministrativeGender
  birthDate?: string
}

/**
 * Is it offered to this patient on `at`? Every unknown fact (sex `other`/`unknown`, no birth date)
 * offers rather than hides: the cost of an extra line is a glance, the cost of a hidden programme
 * is care not given.
 */
export function isEligible(
  eligibility: Eligibility | undefined,
  subject: EligibilitySubject,
  at: Date,
): boolean {
  if (!eligibility) return true
  const { sex, minAgeYears, maxAgeYears } = eligibility
  if (
    sex != null &&
    (subject.gender === 'female' || subject.gender === 'male') &&
    subject.gender !== sex
  ) {
    return false
  }
  const age = subject.birthDate ? ageYears(subject.birthDate, at) : Number.NaN
  if (!Number.isFinite(age)) return true
  if (minAgeYears != null && age < minAgeYears) return false
  if (maxAgeYears != null && age > maxAgeYears) return false
  return true
}
