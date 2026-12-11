import { SCHEDULE_FANC4, SCHEDULE_WHO8 } from './cpnContent'
import type { VisitScheduleEntry } from './types'
import { addDays } from './obstetric'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { DEFAULT_GESTATION_DAYS } from './obstetric'

export type CpnScheduleMode = 'FANC4' | 'WHO8'

/** Schedule applied when the site states no preference — SSOT for the resolver AND for provenance. */
const DEFAULT_CPN_SCHEDULE: CpnScheduleMode = 'FANC4'

/**
 * Which calendar the site runs. Named separately from `resolveSchedule` because a date derived from
 * it must record WHICH calendar produced it: the setting is mutable and lives outside the signed
 * content pack, so the entries alone do not make the derivation reproducible.
 */
export function resolveScheduleMode(site?: Pick<SiteSingleton, 'cpnSchedule'> | null): CpnScheduleMode {
  return site?.cpnSchedule === 'WHO8' ? 'WHO8' : DEFAULT_CPN_SCHEDULE
}

/** Active CPN schedule for the site (default FANC-4). */
export function resolveSchedule(site?: Pick<SiteSingleton, 'cpnSchedule'> | null): VisitScheduleEntry[] {
  return resolveScheduleMode(site) === 'WHO8' ? SCHEDULE_WHO8 : SCHEDULE_FANC4
}

/** Gestation length (days) per the site's convention (default WHO 280 days). */
export function resolveTermDays(site?: Pick<SiteSingleton, 'termDays'> | null): number {
  return site?.termDays ?? DEFAULT_GESTATION_DAYS
}

/**
 * The rank to propose for the next antenatal visit: the first one after the highest rank already
 * done in this pregnancy (`doneCodes`, finished visits). With none done it is the first rank — a
 * first recorded visit late in pregnancy is still the first, and the window warning saying so is
 * the clinical signal.
 */
export function nextVisitRank(
  schedule: readonly VisitScheduleEntry[],
  doneCodes: readonly string[],
): VisitScheduleEntry | undefined {
  const done = schedule.filter((v) => doneCodes.includes(v.code))
  if (done.length === 0) return schedule[0]
  const highest = Math.max(...done.map((v) => v.rang))
  return schedule.find((v) => v.rang > highest) ?? schedule[schedule.length - 1]
}

export function scheduleEntry(
  schedule: VisitScheduleEntry[],
  typeCode: string,
): VisitScheduleEntry | undefined {
  return schedule.find((v) => v.code === typeCode)
}

/** Locale-free window miss — the StartVisit screen formats via `S.clinical.visitEarly` / `visitLate`. */
export type VisitWindowWarning = {
  kind: 'early' | 'late'
  saWeeks: number
  saMin: number
  saMax: number
}

/** Warns if the visit's gestational age is outside the recommended window for this rank. */
export function visitWindowWarning(
  entry: VisitScheduleEntry,
  saWeeks: number,
): VisitWindowWarning | null {
  if (saWeeks < entry.saMin) {
    return { kind: 'early', saWeeks, saMin: entry.saMin, saMax: entry.saMax }
  }
  if (saWeeks > entry.saMax) {
    return { kind: 'late', saWeeks, saMin: entry.saMin, saMax: entry.saMax }
  }
  return null
}

/** Next scheduled visit per the calendar (target date in days since DDR). */
export function suggestNextVisitDate(
  lmp: string,
  currentCode: string,
  schedule: VisitScheduleEntry[],
): string | undefined {
  const current = schedule.find((v) => v.code === currentCode)
  if (!current) return undefined
  const next = schedule.find((v) => v.rang === current.rang + 1)
  if (!next) return undefined
  return addDays(lmp, next.saCible * 7)
}
