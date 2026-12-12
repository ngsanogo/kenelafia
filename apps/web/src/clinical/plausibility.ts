/**
 * Input plausibility bounds (typo safeguards, not clinical alerts). TO BE VALIDATED BY A CLINICIAN.
 * Issues carry `range` / `refused`; panels format via `S.encounter.plausibilityImpossible` /
 * `plausibilityOutOfRange`.
 */

import { ADULT_AGE_MIN_YEARS } from './thresholdAge'

export interface PlausibilityIssue {
  conceptCode: string
  level: 'warning' | 'critical'
  /** Refused save — not confirmable like soft `hard` bounds. */
  refused?: boolean
  /** Inclusive envelope named in the refusal, e.g. `25–45`. */
  range?: string
}

/** Typo envelopes — not clinical thresholds (e.g. 39.5 °C still alerts separately). */
const IMPOSSIBLE_BOUNDS: Record<string, { min: number; max: number }> = {
  temperature: { min: 25, max: 45 },
}

/**
 * Soft numeric bounds for adults; `hard` asks for confirmation before save. Must match signed pack
 * `absolute` rows (`thresholdIntegrity.ts` at load).
 */
export const NUMERIC_BOUNDS: Record<string, { min?: number; max?: number; hard?: boolean }> = {
  poids: { min: 30, max: 200 },
  taille: { min: 120, max: 210 },
  'ta-systolique': { min: 60, max: 260 },
  'ta-diastolique': { min: 30, max: 160 },
  // §7.1 — confirm-gated bound; clinician sign-off still open. Wide of the normal 110–160 so that
  // only a dropped or doubled digit falls outside, and a real extreme saves once confirmed.
  'frequence-cardiaque-foetale': { min: 50, max: 240, hard: true },
  temperature: { min: 34, max: 43 },
  'hauteur-uterine': { min: 5, max: 50 },
  'taux-hemoglobine': { min: 2, max: 20 },
  'frequence-cardiaque': { min: 30, max: 220 },
  pouls: { min: 30, max: 200 },
  'frequence-respiratoire': { min: 8, max: 60 },
  spo2: { min: 50, max: 100 },
  'douleur-evas': { min: 0, max: 10 },
  'perimetre-cranien': { min: 25, max: 60 },
  'age-gestationnel-sa': { min: 0, max: 45 },
  'glycemie-jeun': { min: 0.3, max: 3 },
  'vision-loin': { min: 0, max: 2 },
  'vision-loin-od': { min: 0, max: 2 },
  'vision-loin-og': { min: 0, max: 2 },
  'vision-pres': { min: 0, max: 2 },
  ishihara: { min: 0, max: 24 },
}

/**
 * The fetal heart rate has a code of its own on the partogram. It answers to the bound of the visit's,
 * the one the signed pack holds, so the two cannot drift apart.
 */
const BOUND_OF: Record<string, string> = {
  'rythme-cardiaque-foetal': 'frequence-cardiaque-foetale',
}

/**
 * Pediatric weight/height overrides — adult floors would flag every child as a typo.
 */
// `Partial<typeof NUMERIC_BOUNDS>` is useless here: Record keys are already optional; Partial only
// adds `| undefined` to values and breaks the spread return type.
export const PEDIATRIC_NUMERIC_OVERRIDES: typeof NUMERIC_BOUNDS = {
  poids: { min: 0.5, max: 120 },
  taille: { min: 40, max: 200 },
}

export interface PlausibilityContext {
  /** Completed years; when < 18, pediatric overrides apply to weight and height. */
  ageYears?: number
}

export function numericBoundsForAge(ageYears?: number): typeof NUMERIC_BOUNDS {
  if (ageYears != null && ageYears < ADULT_AGE_MIN_YEARS) {
    return { ...NUMERIC_BOUNDS, ...PEDIATRIC_NUMERIC_OVERRIDES }
  }
  return NUMERIC_BOUNDS
}

function outOfBounds(v: number, min?: number, max?: number): boolean {
  if (min != null && v < min) return true
  if (max != null && v > max) return true
  return false
}

function rangeLabel(min?: number, max?: number): string {
  if (min != null && max != null) return `${min}–${max}`
  if (min != null) return `≥ ${min}`
  return `≤ ${max}`
}

/** Checks entered numeric values against plausibility bounds. */
export function checkPlausibility(
  values: Record<string, unknown>,
  ctx: PlausibilityContext = {},
): PlausibilityIssue[] {
  const bounds = numericBoundsForAge(ctx.ageYears)
  const issues: PlausibilityIssue[] = []
  const codes = new Set([
    ...Object.keys(bounds),
    ...Object.keys(IMPOSSIBLE_BOUNDS),
    ...Object.keys(BOUND_OF),
  ])
  for (const code of codes) {
    const raw = values[code]
    if (typeof raw !== 'number' || Number.isNaN(raw)) continue
    const impossible = IMPOSSIBLE_BOUNDS[code]
    if (impossible && outOfBounds(raw, impossible.min, impossible.max)) {
      issues.push({
        conceptCode: code,
        level: 'critical',
        refused: true,
        range: rangeLabel(impossible.min, impossible.max),
      })
      continue
    }
    const b = bounds[BOUND_OF[code] ?? code]
    if (!b || !outOfBounds(raw, b.min, b.max)) continue
    issues.push({
      conceptCode: code,
      level: b.hard ? 'critical' : 'warning',
      range: rangeLabel(b.min, b.max),
    })
  }
  return issues
}

/** `refused` overrides confirmation; impossible values are not overridable. */
export function plausibilitySaveDecision(
  issues: readonly PlausibilityIssue[],
  confirmed: boolean,
): 'ok' | 'confirm' | 'refused' {
  if (issues.some((issue) => issue.refused)) return 'refused'
  if (!confirmed && hasBlockingPlausibility(issues)) return 'confirm'
  return 'ok'
}

/** True if at least one blocking (hard) issue is present. */
export function hasBlockingPlausibility(issues: readonly PlausibilityIssue[]): boolean {
  return issues.some((i) => i.level === 'critical')
}
