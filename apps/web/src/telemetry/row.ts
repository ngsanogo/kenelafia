import {
  TELEMETRY_NONE,
  type DurationBucket,
  type ErrorNameBucket,
  type ModuleId,
  type NavigationKind,
  type TelemetryCode,
  type TelemetrySafetyRule,
} from '@kenelafia/api-contract'

/**
 * One aggregated counter row. Every dimension is a closed union or `'-'` — never undefined:
 * IndexedDB skips null/undefined in indexes; PostgreSQL `ON CONFLICT` never matches NULL.
 */
export interface TelemetryRow {
  /** Composed by `telemetryKey` — the primary key. */
  key: string
  /** Store generation. Distinguishes "reset to zero" from "no activity" (see TelemetryEpochSingleton). */
  epoch: string
  /** LOCAL calendar day of the workstation ('YYYY-MM-DD'), never the UTC instant. */
  day: string
  code: TelemetryCode
  module: ModuleId | typeof TELEMETRY_NONE
  role: string
  errorName: ErrorNameBucket | typeof TELEMETRY_NONE
  duration: DurationBucket | typeof TELEMETRY_NONE
  navigation: NavigationKind | typeof TELEMETRY_NONE
  /** Absent from a row stored before the dimension existed: read as `'-'`. */
  rule?: TelemetrySafetyRule | typeof TELEMETRY_NONE
  appVersion: string
  /** `${engine}-${majorVersion}`, e.g. `chromium-142`. Never the raw user-agent. */
  engine: string
  count: number
}

/** Dimensions of a row, minus the counter — what identifies it. */
export type TelemetryKeyParts = Omit<TelemetryRow, 'key' | 'count'>

/** Primary key; hand-composed so rows with absent dimensions (most crashes) still exist. */
export function telemetryKey(p: TelemetryKeyParts): string {
  return [
    p.epoch,
    p.day,
    p.code,
    p.module,
    p.role,
    p.errorName,
    p.duration,
    p.navigation,
    p.appVersion,
    p.engine,
    // Last, and only when set: the key of every row without a rule stays what it was, so a count
    // stored before the dimension existed goes on growing in the same row.
    ...(p.rule && p.rule !== TELEMETRY_NONE ? [p.rule] : []),
  ].join('|')
}

/**
 * Browser engine as `${engine}-${major}`. Never store the raw UA (fingerprint; some ROMs put the
 * device name in it). Most-specific probe first — Samsung/Edge claim Chrome; iOS browsers claim Safari.
 */
function majorAfter(userAgent: string, markers: readonly string[]): string | null {
  for (const marker of markers) {
    const at = userAgent.indexOf(marker)
    if (at < 0) continue
    let i = at + marker.length
    let digits = ''
    while (i < userAgent.length) {
      const ch = userAgent.charAt(i)
      if (ch < '0' || ch > '9') break
      digits += ch
      i += 1
    }
    if (digits) return digits
  }
  return null
}

export function browserEngine(userAgent: string): string {
  const samsung = majorAfter(userAgent, ['SamsungBrowser/'])
  if (samsung) return `samsung-${samsung}`
  const firefox = majorAfter(userAgent, ['Firefox/', 'FxiOS/'])
  if (firefox) return `firefox-${firefox}`
  const chromium = majorAfter(userAgent, ['Chrome/', 'Chromium/', 'CriOS/'])
  if (chromium) return `chromium-${chromium}`
  // Safari / WebKit: Version/N … Safari (avoid a quantified regex between the two tokens).
  const versionAt = userAgent.indexOf('Version/')
  const safariAt = userAgent.indexOf('Safari')
  if (versionAt >= 0 && safariAt > versionAt) {
    const major = majorAfter(userAgent.slice(versionAt), ['Version/'])
    if (major) return `webkit-${major}`
  }
  return 'other-0'
}

/** Wall-clock ms onto a bucket — a raw duration is high-cardinality. */
export function durationBucket(ms: number): DurationBucket {
  if (ms < 1000) return 'lt1s'
  if (ms < 3000) return '1to3s'
  if (ms < 10_000) return '3to10s'
  return 'gte10s'
}
