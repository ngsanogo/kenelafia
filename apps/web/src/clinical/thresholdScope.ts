import type { AdministrativeGender } from '@kenelafia/domain/entities'
import { evalExpr, expressionIdentifiers, FN_REGISTRY, type Scope } from '@/forms/expr'
import { thresholdMatchesAge } from './thresholdAge'
import type { ThresholdDef } from './types'

/**
 * Which signed thresholds apply: age window (`thresholdAge.ts`) plus optional `criteria` (sex,
 * pregnancy, gestational age) so one concept can carry several intervals.
 */

/**
 * Patient context for `criteria`; every field may be unknown on a walk-in visit.
 */
export interface ThresholdContext {
  /** Whole years at the reference date. */
  ageYears?: number
  sex?: AdministrativeGender
  /** Known-pregnant (an OPEN pregnancy record exists). `undefined` = not known either way. */
  pregnant?: boolean
  /** Gestational age in weeks of amenorrhoea, when derivable. */
  gestationalWeeks?: number
}

/**
 * Whitelisted `criteria` identifiers; unknown names fail pack validation (avoids silent `$sexe`-style
 * typos that disable alerts).
 */
export const CRITERIA_IDENTIFIERS: readonly string[] = [
  '$age',
  '$sex',
  '$pregnant',
  '$gestationalWeeks',
  '$fn',
]

/** Scope for the interpreter; keys always present, values may be `undefined`. */
function criteriaScope(ctx: ThresholdContext): Scope {
  return {
    $age: ctx.ageYears,
    $sex: ctx.sex,
    $pregnant: ctx.pregnant,
    $gestationalWeeks: ctx.gestationalWeeks,
    $fn: FN_REGISTRY,
  }
}

/**
 * Applies when age matches and `criteria` is absent or not exactly `false` — unknown context keeps
 * the bound (over-warning beats a silently dropped alert). Strict authors use `$pregnant === true`.
 * `catch` keeps the alert; unparseable criteria are rejected at pack load.
 */
export function thresholdApplies(t: ThresholdDef, ctx: ThresholdContext): boolean {
  if (!thresholdMatchesAge(t, ctx.ageYears, ctx.pregnant)) return false
  if (t.criteria == null) return true
  try {
    return evalExpr(t.criteria, criteriaScope(ctx)) !== false
  } catch {
    return true
  }
}

/** Clinical thresholds for this patient (`absolute` input bounds excluded). */
export function applicableThresholds(thresholds: ThresholdDef[], ctx: ThresholdContext): ThresholdDef[] {
  return thresholds.filter((t) => t.class !== 'absolute' && thresholdApplies(t, ctx))
}

/** Pack-load validation for `criteria`; `allowed` is injectable for tests. */
export function criteriaProblems(
  t: ThresholdDef,
  allowed: readonly string[] = CRITERIA_IDENTIFIERS,
): string[] {
  if (t.criteria == null) return []
  let identifiers: string[]
  try {
    identifiers = expressionIdentifiers(t.criteria)
  } catch (e) {
    return [
      `Threshold ${t.conceptCode}: unreadable criteria « ${t.criteria} » — ${
        e instanceof Error ? e.message : String(e)
      }`,
    ]
  }
  const unknown = identifiers.filter((name) => !allowed.includes(name))
  return unknown.map(
    (name) => `Threshold ${t.conceptCode}: criteria references « ${name} », outside patient context`,
  )
}
