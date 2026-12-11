/**
 * Sync client tuning — SSOT for intervals, timeouts and batch sizes.
 * Shared by SyncEngine, fetch layer and tests.
 */

/** Hard limit on outbound sync HTTP calls (2G / half-open connections). */
export const SYNC_FETCH_TIMEOUT_MS = 45_000

/**
 * Hard limit on an attachment blob transfer (the presigned PUT/GET against the object store).
 *
 * Longer than `SYNC_FETCH_TIMEOUT_MS` because this one carries megabytes, not a JSON envelope — an
 * X-ray over a district link legitimately needs minutes. It still must be bounded: this is the
 * first stage of the cycle, so one half-open connection would otherwise freeze push and pull too.
 */
export const ATTACHMENT_BLOB_TIMEOUT_MS = 180_000

/** Auto-sync when outbox has pending changes. */
export const SYNC_INTERVAL_ACTIVE_MS = 60_000

/** Auto-sync when idle (no pending outbox entries). */
export const SYNC_INTERVAL_IDLE_MS = 300_000

/**
 * Relative jitter applied to auto-sync intervals and the online debounce.
 * Prevents a fleet of workstations from hammering the server in lockstep after a power restore.
 */
export const SYNC_INTERVAL_JITTER_FRACTION = 0.2

/** Consecutive transport failures (health OR push/pull) before the circuit opens. */
export const SYNC_CIRCUIT_FAILURE_THRESHOLD = 3

/** How long the circuit stays open before probing again. */
export const SYNC_CIRCUIT_COOLDOWN_MS = 60_000

/** Keep acked changeLog rows this many days before purge. */
export const CHANGELOG_ACK_RETENTION_DAYS = 7

/** Max audit events pushed per sync cycle. */
export const AUDIT_PUSH_BATCH_SIZE = 100

/** Apply ±fraction jitter around a base delay (never below 0). */
export function withJitter(baseMs: number, fraction = SYNC_INTERVAL_JITTER_FRACTION): number {
  if (baseMs <= 0 || fraction <= 0) return Math.max(0, baseMs)
  const span = baseMs * fraction
  return Math.max(0, Math.round(baseMs - span + Math.random() * 2 * span))
}
