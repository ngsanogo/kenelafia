import { criteriaProblems } from './thresholdScope'
import type { ThresholdDef, ThresholdPredicate } from './types'

/**
 * STRUCTURAL invariants of the threshold table, fed to `validateContentPack()` — which
 * `contentTrust.ts` runs at load and treats as fail-closed (`invalid-content`).
 *
 * These check the SHAPE of the safety net, never the clinical merit of a number (§7). What they
 * catch is a bound that exists on paper and can never fire — the hollow-guarantee class this
 * repository keeps meeting: a rule someone reads in the signed pack, believes is protecting a
 * patient, and which no runtime path can ever reach.
 *
 * Every check takes its inputs as arguments rather than importing the live pack, so a test can
 * hand it a deliberately broken table and require red. A guard that can only be run against
 * content known to be correct proves nothing.
 */

/**
 * Numeric input bound, as `plausibility.ts` declares it.
 * `hard` = critical → the save asks for confirmation; it is NOT a refusal
 * (refusals are `IMPOSSIBLE_BOUNDS` / `refused` on the issue).
 */
export interface AbsoluteBound {
  min?: number
  max?: number
  hard?: boolean
}

const UPPER_OPS = new Set(['>=', '>'])
const LOWER_OPS = new Set(['<=', '<'])

function mildest(
  thresholds: ThresholdDef[],
  cls: ThresholdDef['class'],
  ops: Set<string>,
  keep: (a: number, b: number) => number,
): number | undefined {
  let out: number | undefined
  for (const t of thresholds) {
    if (t.class !== cls || !t.predicate || !ops.has(t.predicate.op)) continue
    out = out == null ? t.predicate.value : keep(out, t.predicate.value)
  }
  return out
}

/**
 * The severity LADDER must climb. A `normal` upper bound above the `critical` one leaves the
 * warning band empty: every value that reaches the reference edge has already tripped the
 * emergency, so the milder alert never shows although the pack advertises it. Same story mirrored
 * downwards. Only `class` can express this — under a flat `kind` the two bounds were
 * indistinguishable and the inversion was unsayable, hence undetectable.
 */
function ladderProblems(conceptCode: string, thresholds: ThresholdDef[]): string[] {
  const problems: string[] = []
  const normalHigh = mildest(thresholds, 'normal', UPPER_OPS, Math.min)
  const criticalHigh = mildest(thresholds, 'critical', UPPER_OPS, Math.min)
  if (normalHigh != null && criticalHigh != null && normalHigh > criticalHigh) {
    problems.push(
      `Threshold ${conceptCode}: normal high bound ${normalHigh} above critical ${criticalHigh} — the normal alert can never show`,
    )
  }
  const normalLow = mildest(thresholds, 'normal', LOWER_OPS, Math.max)
  const criticalLow = mildest(thresholds, 'critical', LOWER_OPS, Math.max)
  if (normalLow != null && criticalLow != null && normalLow < criticalLow) {
    problems.push(
      `Threshold ${conceptCode}: normal low bound ${normalLow} below critical ${criticalLow} — the normal alert can never show`,
    )
  }
  return problems
}

/**
 * A clinical bound outside a hard (confirm-gated) input range is unreachable only if the
 * caregiver never confirms past it — still, pack authors treat hard bounds as the practical
 * envelope. Soft plausibility bounds are not checked here. True refusals (`IMPOSSIBLE_BOUNDS`)
 * are a separate layer in `plausibility.ts`.
 */
function reachabilityProblems(
  conceptCode: string,
  thresholds: ThresholdDef[],
  bound: AbsoluteBound | undefined,
): string[] {
  if (!bound?.hard) return []
  const problems: string[] = []
  for (const t of thresholds) {
    if (t.class === 'absolute' || !t.predicate) continue
    const outside = predicateOutside(t.predicate, bound)
    if (outside) {
      problems.push(
        `Threshold ${conceptCode}: clinical bound ${t.predicate.op} ${t.predicate.value} outside blocking range ${bound.min ?? '−∞'}–${bound.max ?? '+∞'} — unreachable`,
      )
    }
  }
  return problems
}

/** Can no admissible value satisfy this predicate inside the blocking range? */
function predicateOutside(p: ThresholdPredicate, bound: AbsoluteBound): boolean {
  const { min, max } = bound
  switch (p.op) {
    case '>=':
      return max != null && p.value > max
    case '>':
      return max != null && p.value >= max
    case '<=':
      return min != null && p.value < min
    case '<':
      return min != null && p.value <= min
    case '==':
    case '!=':
      return (min != null && p.value < min) || (max != null && p.value > max)
  }
}

/** The `<min>–<max>` range an `absolute` rule's prose announces after the word `hors`. */
const ANNOUNCED_RANGE = /\bhors\s+(\d+(?:[.,]\d+)?)\s*[–-]\s*(\d+(?:[.,]\d+)?)/

function announcedRange(rule: string): { min: number; max: number } | undefined {
  const m = ANNOUNCED_RANGE.exec(rule)
  if (!m) return undefined
  return { min: Number(m[1].replace(',', '.')), max: Number(m[2].replace(',', '.')) }
}

/**
 * An `absolute` row that announces a range in its rule (`hors 30–200`) is a promise the input
 * check keeps. When the enforced bound is missing or differs, the reader of the signed pack
 * believes a typo guard exists that the form never runs. The level must agree too: a `critical`
 * absolute row is the confirm-gated (`hard`) bound, a `warning` one is not.
 */
function announcedRangeProblems(
  conceptCode: string,
  thresholds: ThresholdDef[],
  bound: AbsoluteBound | undefined,
): string[] {
  const problems: string[] = []
  for (const t of thresholds) {
    if (t.class !== 'absolute') continue
    const announced = announcedRange(t.rule)
    if (!announced) continue
    if (!bound) {
      problems.push(
        `Threshold ${conceptCode}: the pack announces ${announced.min}–${announced.max} but no input bound enforces it`,
      )
      continue
    }
    if (bound.min !== announced.min || bound.max !== announced.max) {
      problems.push(
        `Threshold ${conceptCode}: the pack announces ${announced.min}–${announced.max} but the input bound is ${bound.min ?? '−∞'}–${bound.max ?? '+∞'}`,
      )
    }
    if ((t.level === 'critical') !== Boolean(bound.hard)) {
      problems.push(
        `Threshold ${conceptCode}: absolute row level ${t.level} disagrees with the input bound (${bound.hard ? 'hard' : 'soft'})`,
      )
    }
  }
  return problems
}

/** All structural problems of a threshold table. Empty array = consistent. */
export function thresholdProblems(
  thresholds: ThresholdDef[],
  absoluteBounds: Record<string, AbsoluteBound>,
): string[] {
  const problems: string[] = []
  const byConcept = new Map<string, ThresholdDef[]>()
  for (const t of thresholds) {
    problems.push(...criteriaProblems(t))
    const list = byConcept.get(t.conceptCode) ?? []
    list.push(t)
    byConcept.set(t.conceptCode, list)
  }
  for (const [conceptCode, list] of byConcept) {
    problems.push(...ladderProblems(conceptCode, list))
    problems.push(...reachabilityProblems(conceptCode, list, absoluteBounds[conceptCode]))
    problems.push(...announcedRangeProblems(conceptCode, list, absoluteBounds[conceptCode]))
  }
  return problems
}
