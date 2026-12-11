import { addDays } from './obstetric'

/**
 * Declarative dose-interval schedules for the CPN prevention schemes: tetanus (VAT), intermittent
 * preventive treatment (TPI-SP), iron-folate supplementation, deworming. Each scheme's recorded
 * dose/status plus a declarative interval derives a suggested due date, on the model of
 * `suggestNextVisitDate` for the visit calendar.
 *
 * Distinct from the immunization calendar (`reference/vaccineCatalog.ts`): the EPI calendar keys
 * each dose to an age since birth, whereas these schemes key each dose to the interval since the
 * previous dose of the same scheme, or repeat a status at a fixed cadence. Also distinct from the
 * program-pathway ladder (`catalog.ts`, `transitionRules`), which tracks how many doses were given
 * as a protection state rather than when the next one falls due; the two share the same value-set
 * codes (`VS_VAT_DOSE`, `VS_TPI_SP_DOSE`).
 *
 * ⛔ §7 — DRAFT CLINICAL CONTENT, NOT VALIDATED. What is safe here is the structure; the interval
 * values below follow WHO patterns common to West Africa, but every national programme adjusts
 * them, and a due date computed from an unvalidated interval must never be presented to a clinician
 * as authoritative. The derivation warns and never blocks. Because these are clinical assertions,
 * they are projected into the signed content pack (`registry.ts`,
 * `contentPackSource().doseSchedules`) so an edit is tamper-evident and a clinician's correction
 * ships as a re-signature, not an application release.
 *
 * Source language = French for display fields, as clinical catalogue content.
 */

/** How a scheme's recorded state names its doses. */
type DoseScheduleKind =
  /** A coded series where each answer code is one dose (VAT1…VAT5, TPISP1…TPISP5). */
  | 'coded-series'
  /** A boolean status repeated at a fixed cadence (iron-folate refill, deworming round). */
  | 'periodic-status'

/** One dose of a coded series, with the minimum interval since the PREVIOUS dose of the series. */
interface DoseScheduleStep {
  /** The value-set answer code for this dose — e.g. `VAT2`. Must exist in the scheme's answer set. */
  code: string
  /** 1-based rank within the series. Strictly increasing, contiguous from 1. */
  rank: number
  /**
   * Minimum whole weeks that must elapse after the previous dose before this one is due. Absent on
   * rank 1 (there is no previous dose to count from — the first dose is due when the scheme starts,
   * a decision left to the clinician, not derived here).
   */
  minWeeksSincePrevious?: number
}

/** A dose-interval schedule for one prevention scheme. */
export interface DoseScheduleRule {
  /** Concept whose recorded value (coded-series) or status (periodic-status) drives the derivation. */
  conceptCode: string
  /** Programme name, for a screen that states which scheme produced a due date. */
  frLabel: string
  kind: DoseScheduleKind
  /**
   * `coded-series`: the ordered dose steps (VAT1…VAT5). Absent for `periodic-status`.
   */
  steps?: readonly DoseScheduleStep[]
  /**
   * `periodic-status`: whole weeks between two administrations of the repeated status. Absent for
   * `coded-series`.
   */
  repeatEveryWeeks?: number
  /**
   * Doses (coded-series) or rounds (periodic-status) the programme requires for protection — the WHO
   * "≥ N" the pathway ladder also encodes. Carried here so a screen can say "1 of 3 given" without
   * re-deriving the target elsewhere.
   */
  requiredMin: number
  /** Provenance / clinical source note. */
  source: string
}

/**
 * The prevention-scheme dose schedules embedded in this build. ⛔ §7 DRAFT — see the file header.
 *
 * VAT and TPI-SP carry PER-STEP intervals rather than one constant: the WHO maternal-tetanus series
 * widens (VAT2 four weeks after VAT1, then six months, then a year), so a single interval would be
 * clinically wrong for the later boosters. Iron-folate and deworming are status repeats, not a
 * numbered series, so they are modelled as a cadence.
 */
export const DOSE_SCHEDULES: readonly DoseScheduleRule[] = [
  {
    conceptCode: 'vat-dose',
    frLabel: 'Vaccination antitétanique (VAT)',
    kind: 'coded-series',
    // WHO maternal-tetanus schedule (TT/VAT): 2nd dose ≥ 4 weeks after the 1st, 3rd ≥ 6 months
    // after the 2nd, 4th ≥ 1 year after the 3rd, 5th ≥ 1 year after the 4th. Two doses confer
    // protection for the current pregnancy; five give lifelong cover.
    steps: [
      { code: 'VAT1', rank: 1 },
      { code: 'VAT2', rank: 2, minWeeksSincePrevious: 4 },
      { code: 'VAT3', rank: 3, minWeeksSincePrevious: 26 },
      { code: 'VAT4', rank: 4, minWeeksSincePrevious: 52 },
      { code: 'VAT5', rank: 5, minWeeksSincePrevious: 52 },
    ],
    requiredMin: 2,
    source: 'WHO maternal tetanus (TT/VAT)',
  },
  {
    conceptCode: 'tpi-sp-dose',
    frLabel: 'TPI-SP (traitement préventif intermittent)',
    kind: 'coded-series',
    // WHO IPTp-SP: one dose at each scheduled ANC contact from the second trimester, doses ≥ 4 weeks
    // apart, up to delivery. Three doses is the recommended minimum course. Modelled as a constant
    // 4-week floor between consecutive doses.
    steps: [
      { code: 'TPISP1', rank: 1 },
      { code: 'TPISP2', rank: 2, minWeeksSincePrevious: 4 },
      { code: 'TPISP3', rank: 3, minWeeksSincePrevious: 4 },
      { code: 'TPISP4', rank: 4, minWeeksSincePrevious: 4 },
      { code: 'TPISP5', rank: 5, minWeeksSincePrevious: 4 },
    ],
    requiredMin: 3,
    source: 'WHO IPTp-SP ≥ 3 doses, ≥ 4 weeks apart',
  },
  {
    conceptCode: 'supplementation-fer-folates',
    frLabel: 'Supplémentation fer + acide folique',
    kind: 'periodic-status',
    // Daily supplementation dispensed as a monthly refill through the pregnancy; the derivation
    // suggests the next refill four weeks after the last recorded dispensation.
    repeatEveryWeeks: 4,
    requiredMin: 1,
    source: 'WHO daily iron-folate, monthly refill',
  },
  {
    conceptCode: 'deparasitage',
    frLabel: 'Déparasitage (albendazole / mébendazole)',
    kind: 'periodic-status',
    // Deworming once per trimester after the first, i.e. roughly every 12 weeks.
    repeatEveryWeeks: 12,
    requiredMin: 1,
    source: 'WHO deworming once per trimester',
  },
] as const

/** A suggested next dose/round for one prevention scheme. */
export interface DoseDue {
  conceptCode: string
  /** Programme label, resolved live from the rule. */
  frLabel: string
  /** 1-based rank of the NEXT dose (coded-series), or of the next round (periodic-status). */
  nextRank: number
  /**
   * Answer code of the next dose for a coded series (`VAT3`), or `null` for a periodic status, which
   * has no per-dose code.
   */
  nextCode: string | null
  /** Date the next dose becomes due, 'YYYY-MM-DD'. */
  dueDate: string
  /** True once the required minimum has been reached — the scheme still continues, but is complete. */
  requiredMinReached: boolean
}

/** The rule for a concept code, or undefined. */
export function doseScheduleFor(
  conceptCode: string,
  rules: readonly DoseScheduleRule[] = DOSE_SCHEDULES,
): DoseScheduleRule | undefined {
  return rules.find((r) => r.conceptCode === conceptCode)
}

/**
 * Suggests the next dose/round for a prevention scheme, from the LAST recorded dose and its date.
 *
 * Pure and clock-free, on the model of `suggestNextVisitDate`: "now" never enters — the caller
 * passes the last recorded administration and its date, and gets back when the next one falls due.
 * Whether that date is in the past (overdue) is the caller's comparison, made against an explicit
 * clock, exactly as the visit calendar and immunization status do.
 *
 * Inputs:
 *  - `rule` — the scheme (from `doseScheduleFor`).
 *  - `lastDoseCode` — for a `coded-series`, the answer code of the last dose given (`VAT2`); ignored
 *    for a `periodic-status`, which has no per-dose code.
 *  - `lastGivenIso` — the date that dose/round was recorded, 'YYYY-MM-DD'.
 *
 * Returns `null` when nothing is derivable:
 *  - the last dose is the final one of a coded series (no next step);
 *  - `lastDoseCode` is not a step of the series (an unknown code is not silently treated as dose 1 —
 *    that would fabricate a due date from a typo).
 * Returning `null`, not a guessed date, keeps this in the fail-closed family: no suggestion is safer
 * than a wrong one on a care signal.
 */
export function nextDoseDue(
  rule: DoseScheduleRule,
  lastDoseCode: string | null,
  lastGivenIso: string,
): DoseDue | null {
  if (rule.kind === 'periodic-status') {
    const weeks = rule.repeatEveryWeeks
    if (weeks == null || !(weeks > 0)) return null
    return {
      conceptCode: rule.conceptCode,
      frLabel: rule.frLabel,
      nextRank: 2, // a periodic status has no numbered doses; the "next" is simply the following round
      nextCode: null,
      dueDate: addDays(lastGivenIso, weeks * 7),
      requiredMinReached: rule.requiredMin <= 1,
    }
  }

  const steps = rule.steps ?? []
  const currentIndex = steps.findIndex((s) => s.code === lastDoseCode)
  // Unknown code → no anchor. Do not fall back to "dose 1": deriving a due date from a code the
  // series does not contain is the hollow-guarantee class.
  if (currentIndex === -1) return null
  const next = steps[currentIndex + 1]
  if (!next) return null // last dose of the series — the scheme is finished
  const interval = next.minWeeksSincePrevious ?? 0
  return {
    conceptCode: rule.conceptCode,
    frLabel: rule.frLabel,
    nextRank: next.rank,
    nextCode: next.code,
    dueDate: addDays(lastGivenIso, interval * 7),
    // `next` is a dose the woman has NOT yet received, so the minimum is reached once the count
    // BEFORE this next dose (its rank − 1) meets the requirement.
    requiredMinReached: next.rank - 1 >= rule.requiredMin,
  }
}

/**
 * The prevention due dates a visit's recorded doses imply — the read-only advisory surfaced beside
 * the prevention fields, without persisting anything or altering the existing input.
 *
 * Pure and clock-free: it reads the doses recorded in THIS visit's answers and the visit date, and
 * returns, for each scheme with a recorded dose or a positive status, when the next occurrence
 * falls due. It writes nothing — the caller renders it as a hint. A scheme whose recorded value is
 * absent, empty, `false`, or the last dose of a series contributes nothing (`nextDoseDue` returns
 * `null`).
 *
 * `visitDateIso` is the anchor: the dose the woman received today is the point every interval counts
 * from. Whether a returned date is already in the past is the renderer's comparison, made against an
 * explicit clock — this function never reads one.
 */
export function preventionDueSuggestions(
  values: Readonly<Record<string, unknown>>,
  visitDateIso: string,
  rules: readonly DoseScheduleRule[] = DOSE_SCHEDULES,
): DoseDue[] {
  const out: DoseDue[] = []
  for (const rule of rules) {
    const recorded = values[rule.conceptCode]
    if (rule.kind === 'coded-series') {
      // Only a non-empty answer code anchors a series.
      if (typeof recorded !== 'string' || recorded.length === 0) continue
      const due = nextDoseDue(rule, recorded, visitDateIso)
      if (due) out.push(due)
    } else {
      // A periodic status advances only when it was actually done this visit (boolean true).
      if (recorded !== true) continue
      const due = nextDoseDue(rule, null, visitDateIso)
      if (due) out.push(due)
    }
  }
  return out
}

/**
 * Structural problems in a set of dose schedules, as messages. Empty means sound.
 *
 * Takes its inputs rather than reading the module constant, so the rules can be exercised on
 * fabricated schedules (a duplicate concept, a non-contiguous rank, a code the value set does not
 * carry) that the shipped pack could never trigger — a check nothing can make fail is a check nobody
 * can trust. It says nothing about whether an interval is clinically CORRECT; that is a §7 human
 * judgement.
 *
 * `answerCodesByValueSet` maps each `conceptCode` to the set of answer codes its value set allows,
 * so a step naming `VAT9` (no such answer) is caught the way an immunization line naming an unknown
 * vaccine is: it would compute a due date for a dose no one can record.
 */
export function validateDoseSchedules(
  rules: readonly DoseScheduleRule[],
  answerCodesByConcept: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const rule of rules) {
    if (seen.has(rule.conceptCode)) {
      problems.push(`Dose schedule concept duplicated: ${rule.conceptCode}`)
    }
    seen.add(rule.conceptCode)

    if (!(rule.requiredMin >= 1)) {
      problems.push(`Dose schedule ${rule.conceptCode}: requiredMin must be ≥ 1`)
    }

    if (rule.kind === 'coded-series') {
      const steps = rule.steps ?? []
      if (steps.length === 0) {
        problems.push(`Dose schedule ${rule.conceptCode}: coded-series has no steps`)
      }
      const answers = answerCodesByConcept.get(rule.conceptCode)
      let expectedRank = 1
      for (const step of steps) {
        if (step.rank !== expectedRank) {
          problems.push(
            `Dose schedule ${rule.conceptCode}: ranks must be contiguous from 1, got ${step.rank} at position ${expectedRank}`,
          )
        }
        expectedRank += 1
        if (step.rank > 1 && !(typeof step.minWeeksSincePrevious === 'number')) {
          problems.push(
            `Dose schedule ${rule.conceptCode}/${step.code}: a non-first dose needs minWeeksSincePrevious`,
          )
        }
        if (step.rank === 1 && step.minWeeksSincePrevious !== undefined) {
          problems.push(
            `Dose schedule ${rule.conceptCode}/${step.code}: the first dose cannot have minWeeksSincePrevious`,
          )
        }
        if (answers && !answers.has(step.code)) {
          problems.push(
            `Dose schedule ${rule.conceptCode}: step code ${step.code} is not in its value set`,
          )
        }
      }
      if (rule.repeatEveryWeeks !== undefined) {
        problems.push(`Dose schedule ${rule.conceptCode}: coded-series must not set repeatEveryWeeks`)
      }
    } else {
      if (!(typeof rule.repeatEveryWeeks === 'number' && rule.repeatEveryWeeks > 0)) {
        problems.push(`Dose schedule ${rule.conceptCode}: periodic-status needs repeatEveryWeeks > 0`)
      }
      if (rule.steps !== undefined) {
        problems.push(`Dose schedule ${rule.conceptCode}: periodic-status must not set steps`)
      }
    }
  }
  return problems
}
