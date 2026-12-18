/**
 * Whether unsynced work on this workstation is at risk of loss (pure, no I/O).
 *
 * At risk = pending (not on the server) AND made after the last backup. Scheduling an automatic
 * backup is out of scope: Android cannot silently write to USB, so the product only warns.
 */

/** How exposed the workstation is. `ok` = nothing to say — silence is the default. */
export type BackupRiskLevel = 'ok' | 'warn' | 'danger'

export interface BackupRiskInput {
  /** Wall-clock stamps of every change not yet accepted by the server (outbox: pending + error). */
  pendingChangeTimes: readonly string[]
  /** When the last encrypted backup was exported, if ever. */
  lastBackupAt?: string
  /** Current wall clock. */
  now: string
}

export interface BackupRisk {
  level: BackupRiskLevel
  /** Changes that are neither on the server nor in a backup. */
  atRiskCount: number
  /** Oldest at-risk change; `undefined` when nothing is at risk. */
  atRiskSince?: string
  /** Whole days since `atRiskSince` (0 when nothing is at risk). */
  atRiskDays: number
}

/** A day of unprotected work is worth a nudge. */
const WARN_AFTER_DAYS = 1
/** Three days of unprotected work escalates to danger. */
const DANGER_AFTER_DAYS = 3

const DAY_MS = 24 * 60 * 60 * 1000

/** Whole days between two instants; 0 if `to` precedes `from` or either is unreadable. */
function wholeDaysBetween(from: string, to: string): number {
  const a = Date.parse(from)
  const b = Date.parse(to)
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return Math.max(0, Math.floor((b - a) / DAY_MS))
}

export function assessBackupRisk(input: BackupRiskInput): BackupRisk {
  // A backup taken AFTER a change protects it.
  const atRisk = input.lastBackupAt
    ? input.pendingChangeTimes.filter((t) => t > input.lastBackupAt!)
    : [...input.pendingChangeTimes]

  const [firstAtRisk, ...restAtRisk] = atRisk
  if (firstAtRisk === undefined) return { level: 'ok', atRiskCount: 0, atRiskDays: 0 }

  const atRiskSince = restAtRisk.reduce((min, t) => (t < min ? t : min), firstAtRisk)
  const atRiskDays = wholeDaysBetween(atRiskSince, input.now)
  const level: BackupRiskLevel =
    atRiskDays >= DANGER_AFTER_DAYS ? 'danger' : atRiskDays >= WARN_AFTER_DAYS ? 'warn' : 'ok'

  return { level, atRiskCount: atRisk.length, atRiskSince, atRiskDays }
}
