/**
 * Convert between facility wall-clock strings and real instants via `SiteConfig.timeZone`.
 * Stored appointment strings stay zone-less. Pure: no clock read (`Intl` for zone rules).
 */

import { normalizeLocalDateTime } from './appointmentSlot.js'

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

/** An IANA zone name the runtime knows (`Africa/Bamako`, `Europe/Paris`, `UTC`). */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  try {
    formatterFor(value)
    return true
  } catch {
    return false
  }
}

/** The wall clock of `timeZone` at instant `ms` (epoch milliseconds), to the second. */
export function instantToWallClock(ms: number, timeZone: string): string {
  const parts: Record<string, string> = {}
  for (const part of formatterFor(timeZone).formatToParts(new Date(ms))) parts[part.type] = part.value
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
}

/** Reads a wall clock as if it were UTC: an exact, zone-free number to do arithmetic on. */
function wallAsUtc(wall: string): number {
  return Date.parse(`${wall}Z`)
}

/** How far `timeZone`'s wall clock is ahead of UTC at instant `ms`, in milliseconds. */
function offsetAt(ms: number, timeZone: string): number {
  return wallAsUtc(instantToWallClock(ms, timeZone)) - Math.floor(ms / 1000) * 1000
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Instant when `timeZone`'s wall shows `wall`. On DST overlap take the earlier instant; on a
 * missing wall time, move forward by the gap.
 */
export function wallClockToInstant(wall: string, timeZone: string): number {
  const target = wallAsUtc(normalizeLocalDateTime(wall))
  const before = target - offsetAt(target - DAY_MS, timeZone)
  const after = target - offsetAt(target + DAY_MS, timeZone)
  const shown = normalizeLocalDateTime(wall)
  const matches = [before, after].filter((ms) => instantToWallClock(ms, timeZone) === shown)
  if (matches.length > 0) return Math.min(...matches)
  return before
}
