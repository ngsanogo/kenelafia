import {
  ACTIVITY_SMALL_COUNT_FLOOR,
  isPublishableCount,
  rollUpSmallCounts,
  type RolledUpCounts,
} from '@kenelafia/domain/smallCounts'
import type { ActivityReport } from './activity'

/** A scalar the screen may show, or `null` when it is below the floor and must read "< floor". */
type PublishedScalar = number | null

/**
 * Activity dashboard view after small-count suppression. Applied to the finished
 * {@link ActivityReport} (after period/filters): a count safe over a month can isolate one visit
 * over a day, so suppression follows the view.
 */
export interface PublishedActivityReport {
  floor: number
  visitTotal: PublishedScalar
  noShowCount: PublishedScalar
  /** Rate over fewer than `floor` expected visits points at individuals — withheld. */
  noShowPercent: number | null
  byOrigin: RolledUpCounts
  staffAbsenceWindows: PublishedScalar
  /** Mean of fewer than `floor` waits points at individuals — withheld. */
  averageWaitMinutes: number | null
  waitSampleSize: PublishedScalar
  byDay: RolledUpCounts
  byClinician: RolledUpCounts
  byType: RolledUpCounts
  staffAbsencesByReason: RolledUpCounts
  /** True when anything was rolled up or withheld — the screen says so. */
  anySuppressed: boolean
}

const scalar = (n: number): PublishedScalar => (isPublishableCount(n) ? n : null)

export function publishActivityReport(report: ActivityReport): PublishedActivityReport {
  const byDay = rollUpSmallCounts(report.byDay)
  const byClinician = rollUpSmallCounts(report.byClinician)
  const byType = rollUpSmallCounts(report.byType)
  const staffAbsencesByReason = rollUpSmallCounts(report.staffAbsencesByReason)
  const byOrigin = rollUpSmallCounts(report.byOrigin)
  const waitPublishable = isPublishableCount(report.waitSampleSize)
  const ratePublishable = isPublishableCount(report.attendanceDue)
  const out: PublishedActivityReport = {
    floor: ACTIVITY_SMALL_COUNT_FLOOR,
    visitTotal: scalar(report.visitTotal),
    noShowCount: scalar(report.noShowCount),
    noShowPercent: ratePublishable ? report.noShowPercent : null,
    byOrigin,
    staffAbsenceWindows: scalar(report.staffAbsenceWindows),
    averageWaitMinutes: waitPublishable && report.waitSampleSize > 0 ? report.averageWaitMinutes : null,
    waitSampleSize: scalar(report.waitSampleSize),
    byDay,
    byClinician,
    byType,
    staffAbsencesByReason,
    anySuppressed: false,
  }
  out.anySuppressed =
    [out.visitTotal, out.noShowCount, out.staffAbsenceWindows].some(
      (v, i) => v === null && [report.visitTotal, report.noShowCount, report.staffAbsenceWindows][i] > 0,
    ) ||
    (report.waitSampleSize > 0 && !waitPublishable) ||
    (report.attendanceDue > 0 && !ratePublishable) ||
    [byDay, byClinician, byType, byOrigin, staffAbsencesByReason].some((t) => t.other !== null)
  return out
}
