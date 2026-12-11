/**
 * Client observability seam — structured, closed-vocabulary, PHI-safe by construction.
 *
 * Every field is a union from `@kenelafia/api-contract` — the vocabulary the server validates
 * against — rather than a free string: these events are persisted and pushed to a server, so
 * nothing structural must allow something like `reportEvent('error', 'patient', patient.familyName)`.
 * What is not enumerated cannot be emitted. That is a barrier rather than a convention, and the
 * difference matters: a protection you can forget gets forgotten.
 *
 * NOTE ON `errorName`: callers pass a raw `err.name` and it is bucketed HERE, through
 * `toErrorNameBucket`. Callers are not trusted to bucket it themselves — a single choke point
 * is what makes the guarantee checkable, the same reasoning as `toWireChange` for sync.
 */

import {
  TELEMETRY_DIMENSIONS,
  toErrorNameBucket,
  type DurationBucket,
  type ErrorNameBucket,
  type ModuleId,
  type NavigationKind,
  type TelemetryCode,
  type TelemetrySafetyRule,
} from '@kenelafia/api-contract'

/** Dimensions an event may carry. All optional: which ones are kept depends on the code. */
export interface TelemetryDimensions {
  module?: ModuleId
  /** Role of the signed-in user, or omitted when no session exists (boot, login screen). */
  role?: string
  /** Raw `err.name`; bucketed onto the closed allowlist before it goes anywhere. */
  errorName?: string
  duration?: DurationBucket
  navigation?: NavigationKind
  /** The safety rule of a prescription alert. */
  rule?: TelemetrySafetyRule
}

export interface TelemetryEvent {
  code: TelemetryCode
  module?: ModuleId
  role?: string
  errorName?: ErrorNameBucket
  duration?: DurationBucket
  navigation?: NavigationKind
  rule?: TelemetrySafetyRule
  at: string
}

const listeners = new Set<(ev: TelemetryEvent) => void>()

/** Subscribe to telemetry. Without a subscriber in production, a crash on a clinician's
 * workstation leaves no trace at all. */
export function onTelemetryEvent(listener: (ev: TelemetryEvent) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Keep only the dimensions this code declares.
 *
 * Not defensive clutter: it is what actually bounds the volume. A code carrying every
 * dimension explodes the key space (~40 codes x 13 modules x 13 roles), and most
 * combinations are meaningless anyway — `app.unclean_restart` cannot know a role, because at
 * boot there is no session yet. Silently dropping an undeclared dimension keeps the stored
 * key space equal to the declared one, which is the number we reason about.
 */
function keepDeclaredDimensions(code: TelemetryCode, dims: TelemetryDimensions): TelemetryEvent {
  const declared = new Set<string>(TELEMETRY_DIMENSIONS[code])
  const ev: TelemetryEvent = { code, at: new Date().toISOString() }
  if (declared.has('module') && dims.module !== undefined) ev.module = dims.module
  if (declared.has('role') && dims.role !== undefined) ev.role = dims.role
  if (declared.has('errorName')) ev.errorName = toErrorNameBucket(dims.errorName)
  if (declared.has('duration') && dims.duration !== undefined) ev.duration = dims.duration
  if (declared.has('navigation') && dims.navigation !== undefined) ev.navigation = dims.navigation
  if (declared.has('rule') && dims.rule !== undefined) ev.rule = dims.rule
  return ev
}

/**
 * Report a telemetry event. The ONLY way in.
 *
 * The console line is intentional: it is the developer's window during a session, and it carries
 * the same closed vocabulary as everything else — never a message, never a payload. `no-console`
 * is an ERROR repo-wide, so every remaining console call states its reason at the call site.
 */
export function reportEvent(code: TelemetryCode, dims: TelemetryDimensions = {}): void {
  const ev = keepDeclaredDimensions(code, dims)
  const detail = [ev.module, ev.role, ev.errorName, ev.duration, ev.navigation, ev.rule]
    .filter((v) => v !== undefined)
    .join(' ')
  // eslint-disable-next-line no-console -- the extension point itself: closed vocabulary, never a free-form message
  console.info(`[telemetry] ${ev.code}${detail ? ` ${detail}` : ''}`)
  for (const l of listeners) l(ev)
}
