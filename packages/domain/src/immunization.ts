import type { Immunization } from './entities'
import {
  CHILD_IMMUNIZATION_SCHEDULE,
  findVaccine,
  type ImmunizationScheduleEntry,
} from './reference/vaccineCatalog'

/**
 * PURE immunisation-status logic: what is due, what is overdue, what is done.
 *
 * ⛔ §7 — this compares against a DRAFT calendar (`@kenelafia/domain/reference/vaccineCatalog`). The
 * arithmetic is safe; the calendar it reads is not yet validated. The UI must present the result as
 * an aid, never as an instruction.
 *
 * Warn-never-block: an overdue dose is information for the clinician, never a refusal.
 */

/** One line of the schedule, resolved against what the child has actually received. */
export interface ImmunizationDue {
  vaccineCode: string
  /** Frozen-free: resolved live from the catalogue, because this is a projection, not a record. */
  label: string
  doseNumber: number
  contactLabel: string
  /** Date the dose becomes due, 'YYYY-MM-DD'. */
  dueDate: string
  /** Past its due date and still not given. */
  overdue: boolean
}

const DAY_MS = 86_400_000

/** Adds whole days to a 'YYYY-MM-DD' date, returning 'YYYY-MM-DD'. UTC throughout. */
function addDays(isoDate: string, days: number): string {
  const base = Date.parse(`${isoDate}T00:00:00.000Z`)
  return new Date(base + days * DAY_MS).toISOString().slice(0, 10)
}

/**
 * Key identifying one scheduled dose. A plain template string, NOT a tuple in a Map key: a `Map`
 * keyed by array never matches, which is the kind of bug that reads as "nothing is ever done".
 */
function doseKey(vaccineCode: string, doseNumber: number): string {
  return `${vaccineCode}#${doseNumber}`
}

/**
 * The child calendar has nothing left to offer: every line's catch-up window has closed. The chart
 * then says so instead of "0 dose(s) sur 0".
 */
export function childScheduleOutgrown(
  birthDate: string,
  asOf: string,
  schedule: readonly ImmunizationScheduleEntry[] = CHILD_IMMUNIZATION_SCHEDULE,
): boolean {
  return schedule.length > 0 && schedule.every((line) => windowClosed(line, birthDate, asOf))
}

/**
 * Doses already accounted for.
 *
 * `not-done` COUNTS as accounted: a dose refused, contraindicated or out of stock was decided upon,
 * and re-listing it as due every day would bury the doses that genuinely still need giving.
 * `entered-in-error` does NOT count — that is the point of the status.
 */
function settledDoses(given: readonly Immunization[]): Set<string> {
  const out = new Set<string>()
  for (const im of given) {
    if (im.status === 'entered-in-error') continue
    if (im.doseNumber == null) continue
    out.add(doseKey(im.vaccineCode, im.doseNumber))
  }
  return out
}

/**
 * The catch-up window of a line has closed at `asOf`: the patient is older than the line's
 * `maxAgeDays`. Such a line is neither due nor late — a 46-year-old is not "late" for a BCG.
 */
function windowClosed(line: ImmunizationScheduleEntry, birthDate: string, asOf: string): boolean {
  return line.maxAgeDays != null && addDays(birthDate, line.maxAgeDays) < asOf
}

/**
 * Schedule lines still outstanding for a child, oldest due first. A line whose catch-up window has
 * closed is left out (`maxAgeDays`).
 *
 * `birthDate` is 'YYYY-MM-DD'; `asOf` is the reference day, also 'YYYY-MM-DD' (the caller decides
 * what "today" means — no hidden clock read, so the function stays pure and testable).
 */
export function dueImmunizations(
  birthDate: string,
  given: readonly Immunization[],
  asOf: string,
  schedule: readonly ImmunizationScheduleEntry[] = CHILD_IMMUNIZATION_SCHEDULE,
): ImmunizationDue[] {
  const settled = settledDoses(given)
  const out: ImmunizationDue[] = []
  for (const line of schedule) {
    if (settled.has(doseKey(line.vaccineCode, line.doseNumber))) continue
    if (windowClosed(line, birthDate, asOf)) continue
    const dueDate = addDays(birthDate, line.ageDays)
    out.push({
      vaccineCode: line.vaccineCode,
      label: findVaccine(line.vaccineCode)?.label ?? line.vaccineCode,
      doseNumber: line.doseNumber,
      contactLabel: line.contactLabel,
      dueDate,
      // Strictly BEFORE today: a dose due today is due, not late.
      overdue: dueDate < asOf,
    })
  }
  return out.sort(
    (a, b) =>
      (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) ||
      (a.vaccineCode < b.vaccineCode ? -1 : a.vaccineCode > b.vaccineCode ? 1 : 0) ||
      a.doseNumber - b.doseNumber,
  )
}

/** Overdue subset — the recall list an EPI session works from. */
export function overdueImmunizations(
  birthDate: string,
  given: readonly Immunization[],
  asOf: string,
  schedule: readonly ImmunizationScheduleEntry[] = CHILD_IMMUNIZATION_SCHEDULE,
): ImmunizationDue[] {
  return dueImmunizations(birthDate, given, asOf, schedule).filter((d) => d.overdue)
}

/**
 * Fraction of scheduled doses settled, as a 0–1 ratio — the per-child coverage figure.
 *
 * Counts only doses whose due date has PASSED: a newborn is not "0% covered", they are simply not
 * yet due, and mixing the two would make every coverage report meaningless. A dose whose catch-up
 * window closed without it is not counted either — it can no longer be given, so it is not
 * "expected"; one that was given still counts.
 */
export function immunizationCoverage(
  birthDate: string,
  given: readonly Immunization[],
  asOf: string,
  schedule: readonly ImmunizationScheduleEntry[] = CHILD_IMMUNIZATION_SCHEDULE,
): { due: number; settled: number; ratio: number } {
  const settled = settledDoses(given)
  let dueCount = 0
  let settledCount = 0
  for (const line of schedule) {
    if (addDays(birthDate, line.ageDays) > asOf) continue
    const isSettled = settled.has(doseKey(line.vaccineCode, line.doseNumber))
    if (!isSettled && windowClosed(line, birthDate, asOf)) continue
    dueCount += 1
    if (isSettled) settledCount += 1
  }
  return {
    due: dueCount,
    settled: settledCount,
    // No doses due yet → 1 (nothing is missing), never 0/0 = NaN leaking into a report.
    ratio: dueCount === 0 ? 1 : settledCount / dueCount,
  }
}
