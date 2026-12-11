/**
 * Obstetric arithmetic — DDR single source, DPA / gestational age DERIVED. Pure, deterministic,
 * testable. Formulas follow national obstetric conventions (FR calendar, OMS/Naegele): calendar
 * days in UTC (never subtracting timestamps in local time, which off-by-ones across DST), remainder
 * 0–6 via non-negative modulo, DPA in pure days (DDR + 280) rather than « +9 months +1 week »
 * (non-deterministic).
 *
 * Term convention « TO BE VALIDATED BY A CLINICIAN »: default 280 j / 40 SA (WHO), overridable to
 * 287 j / 41 SA (French usage) via {@link GESTATION_DAYS}. Externalized, never hard-coded elsewhere.
 */

import { ageYears } from '@kenelafia/domain/birthDate'
import type { Pregnancy } from '@kenelafia/domain/entities'

const MS_PER_DAY = 86_400_000

/** Pregnancy duration options (Naegele) — EXTERNALIZED constant (establishment choice). */
export const GESTATION_DAYS = {
  WHO_40W: 280, // DDR + 280 j = 40 SA — DEFAULT (WHO convention)
  FRANCE_41W: 287, // DDR + 287 j = 41 SA — French usage
} as const

export const DEFAULT_GESTATION_DAYS: number = GESTATION_DAYS.WHO_40W

/** UTC midnight of a date's calendar day (neutralizes time + timezone + DST). */
function utcDay(iso: string): number {
  const d = new Date(iso)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/** Difference in calendar days (a − b), signed. */
export function daysBetween(aIso: string, bIso: string): number {
  return Math.round((utcDay(aIso) - utcDay(bIso)) / MS_PER_DAY)
}

/** Adds n calendar days to a date, returns 'YYYY-MM-DD'. */
export function addDays(iso: string, n: number): string {
  return new Date(utcDay(iso) + n * MS_PER_DAY).toISOString().slice(0, 10)
}

export interface GestationalAge {
  totalDays: number
  weeks: number // completed SA
  days: number // remainder 0–6
  label: string // « 32 SA + 4 j »
}

/**
 * Gestational age at `atIso`, counted from the DDR (amenorrhea). Returns null if the visit date
 * precedes the DDR (inconsistent). Depends on no ambient clock: « today » is explicit.
 */
export function gestationalAge(lmpIso: string, atIso: string): GestationalAge | null {
  const total = daysBetween(atIso, lmpIso)
  if (total < 0) return null
  const weeks = Math.floor(total / 7)
  const days = ((total % 7) + 7) % 7
  return { totalDays: total, weeks, days, label: `${weeks} SA + ${days} j` }
}

/** Estimated due date (Naegele, pure days). */
export function estimatedDueDate(
  lmpIso: string,
  gestationDays: number = DEFAULT_GESTATION_DAYS,
): string {
  return addDays(lmpIso, gestationDays)
}

/** True if the derived GA exceeds 45 SA (> 315 j): DDR probably wrong (plausibility, not clinical). */
export function isImplausibleLmp(lmpIso: string, atIso: string): boolean {
  return daysBetween(atIso, lmpIso) > 315
}

/** Body mass index (derived). Returns null if height is invalid. */
export function bmi(weightKg: number, heightCm: number): number | null {
  // Both measures must be present: a missing one would make the quotient NaN, which the CPN form
  // would print as "NaN kg/m²".
  if (!(heightCm > 0) || !(weightKg > 0)) return null
  const m = heightCm / 100
  return Math.round((weightKg / (m * m)) * 10) / 10
}

/**
 * GPA coherence — arithmetic PLAUSIBILITY (never a clinical threshold). Parity (pregnancies carried
 * beyond viability) cannot exceed gravidity (total number of pregnancies). Non-negativity is already
 * guaranteed at entry (minValue=0). True = inconsistent (to be blocked as a data-entry error, not
 * as an alert).
 *
 * Kept as the narrow two-field check the entry form calls on every keystroke.
 * {@link gpaCoherenceIssues} is the full rule the signed pack states, for the whole record.
 */
export function gpaCoherenceIssue(gravida?: number, para?: number): boolean {
  if (gravida == null || para == null || Number.isNaN(gravida) || Number.isNaN(para)) return false
  return para > gravida
}

/** The GPA fields of one record, all optional — a partially-filled history is the normal case. */
export interface GpaFigures {
  gravida?: number
  para?: number
  abortions?: number
  stillbirths?: number
  termBirths?: number
  pretermBirths?: number
  livingChildren?: number
}

/**
 * Every arithmetic inconsistency in a GPA set — the rule the signed pack states in full
 * (`cpnContent.ts`, threshold on `gestite`): parity ≤ gravidity, (term + preterm) ≤ parity,
 * (parity + abortions) ≤ gravidity.
 *
 * Returns machine-readable codes rather than sentences: the caller renders them through i18n, and a
 * test asserting on a French string would be asserting on a translation.
 *
 * A missing figure is NOT an inconsistency. Half the women arriving for a first ANC visit cannot
 * give a complete obstetric history, and refusing the record over an absent number would push the
 * midwife to invent one — the failure mode this whole area is meant to avoid.
 */
export type GpaIssue =
  | 'para-exceeds-gravida'
  | 'births-exceed-para'
  | 'para-plus-abortions-exceed-gravida'
  | 'living-exceed-births'
  | 'stillbirths-exceed-para'

export function gpaCoherenceIssues(f: GpaFigures): GpaIssue[] {
  const n = (v?: number) => (v == null || Number.isNaN(v) ? undefined : v)
  const [g, p, ab, sb, term, pre, living] = [
    n(f.gravida),
    n(f.para),
    n(f.abortions),
    n(f.stillbirths),
    n(f.termBirths),
    n(f.pretermBirths),
    n(f.livingChildren),
  ]
  const issues: GpaIssue[] = []

  if (g != null && p != null && p > g) issues.push('para-exceeds-gravida')
  if (p != null && term != null && pre != null && term + pre > p) issues.push('births-exceed-para')
  if (g != null && p != null && ab != null && p + ab > g) {
    issues.push('para-plus-abortions-exceed-gravida')
  }
  if (p != null && sb != null && sb > p) issues.push('stillbirths-exceed-para')
  // Living children are counted against births carried to viability, not against gravidity: a
  // pregnancy lost before viability never produced a child to still be alive.
  if (p != null && living != null && living > p) issues.push('living-exceed-births')
  return issues
}

// --- Retrospective entry ----------------------------------------------------------------------

/**
 * LMP reconstructed from a delivery the patient REPORTS, when no record exists.
 *
 * This is the ordinary first ANC visit in the field: the woman arrives with no card, no ultrasound
 * and no diary, and what she can state is "I gave birth around March, at about eight months". A
 * model that only accepts a certain LMP forces the midwife either to leave the history empty or to
 * invent a date — and an invented date is indistinguishable from a measured one once stored. So a
 * reported delivery is an ordinary way to open a past pregnancy, not an exception.
 *
 * The caller MUST record `lmpCertain: false` alongside: the number this returns is an inference
 * from a recollection, and everything derived from it — gestational age, due date — inherits that
 * uncertainty.
 *
 * Returns null when the inputs are outside anything obstetrically meaningful, rather than a date
 * that would look authoritative.
 */
export function lmpFromReportedDelivery(
  deliveryDateIso: string,
  weeksAtDelivery: number,
  daysAtDelivery = 0,
): string | null {
  if (!Number.isFinite(weeksAtDelivery) || !Number.isFinite(daysAtDelivery)) return null
  // 20 SA is below any viable delivery; 45 SA is past the plausibility bound used for a live LMP
  // (`isImplausibleLmp`). Outside that band the recollection is not usable as a date.
  if (weeksAtDelivery < 20 || weeksAtDelivery > 45) return null
  if (daysAtDelivery < 0 || daysAtDelivery > 6) return null
  const total = weeksAtDelivery * 7 + daysAtDelivery
  const lmp = addDays(deliveryDateIso, -total)
  return Number.isNaN(new Date(lmp).getTime()) ? null : lmp
}

/**
 * Maternal age in completed years at a reference date — {@link ageYears}, the one completed-years
 * rule of `@kenelafia/domain`, with an unreadable date or a birth after the reference as `null`.
 */
export function maternalAgeYears(birthDate: string, atIso: string): number | null {
  const age = ageYears(birthDate, new Date(atIso))
  return Number.isFinite(age) && age >= 0 ? age : null
}

/**
 * The obstetric history recorded on the pregnancy (gravidity, parity…), as answers of the CPN
 * form's concepts: carries the G/P entered when opening the pregnancy forward into the CPN form,
 * which otherwise only prefills from earlier visits.
 */
export function pregnancyHistoryAnswers(
  pregnancy: Pick<
    Pregnancy,
    | 'gravida'
    | 'para'
    | 'abortions'
    | 'stillbirths'
    | 'livingChildren'
    | 'termBirths'
    | 'pretermBirths'
    | 'priorCesarean'
  >,
): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {}
  const put = (code: string, v: number | boolean | undefined) => {
    if (v != null) out[code] = v
  }
  put('gestite', pregnancy.gravida)
  put('parite', pregnancy.para)
  put('avortements', pregnancy.abortions)
  put('mort-nes', pregnancy.stillbirths)
  put('enfants-vivants', pregnancy.livingChildren)
  put('grossesses-terme', pregnancy.termBirths)
  put('grossesses-prematurees', pregnancy.pretermBirths)
  put('antecedent-cesarienne', pregnancy.priorCesarean)
  return out
}
