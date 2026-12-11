/**
 * How far this workstation's clock is from the server's.
 *
 * A consultation is dated with the workstation's clock: a dead battery resetting to 1 January, or a
 * wrong time zone, silently misdates every visit unless this is surfaced.
 */

/** Beyond this, the clock is wrong enough to misdate a visit, and the workspace says so. */
export const CLOCK_SKEW_ALERT_MS = 5 * 60_000

/**
 * Milliseconds this clock is ahead of the server's (negative: behind), from one round trip. The
 * server's time is set against the midpoint of the request, so network delay weighs at most half
 * the round trip. Null when the server sent no usable time.
 */
export function measureClockSkew(
  serverTimeIso: string,
  sentAtMs: number,
  receivedAtMs: number,
): number | null {
  const server = Date.parse(serverTimeIso)
  if (!serverTimeIso || !Number.isFinite(server)) return null
  const midpoint = sentAtMs + (receivedAtMs - sentAtMs) / 2
  return Math.round(midpoint - server)
}

export function isClockSkewAlarming(skewMs: number | null | undefined): skewMs is number {
  return skewMs != null && Math.abs(skewMs) > CLOCK_SKEW_ALERT_MS
}
