import type { RememberedServerIdentity, ServerIdentityVerdict } from '@kenelafia/api-contract'
import type { HlcState } from '@kenelafia/core/hlc'
import type { VaultData } from '@kenelafia/core/keyvault'
import type { ProgramId } from './programs'
import type {
  BookingPolicy,
  Dhis2Mapping,
  ModuleId,
  SiteSecuritySettings,
  SmsSettings,
} from '@kenelafia/api-contract'
import { dammChecksum } from './damm36'

/**
 * Local deployment identity: singletons (workstation, site, HLC) + readable ID generation. Everything
 * is SCOPED by site (readable ID prefix + sync boundary). These values are stamped at enrollment and
 * durable for life.
 */

export const SINGLETON = {
  device: 'device',
  site: 'site',
  hlc: 'hlc',
  authLockout: 'auth-lockout',
  vault: 'vault',
  /** Incremental pull cursors per entity type (max HLC received from server). */
  syncPull: 'sync-pull',
  /** Loaded demo dataset version (auto-reload if obsolete). */
  demoSeed: 'demo-seed',
  /** Pre-created multi-role accounts for exhaustive demo. */
  demoAccounts: 'demo-accounts',
  /** Last accessLog seq pushed to central server. */
  auditPush: 'audit-push',
  /** Last exported encrypted backup — measures what is protected NOWHERE. */
  backup: 'backup',
  /** Current tab session lifetime: distinguishes clean shutdown from abrupt cutoff. */
  telemetrySession: 'telemetry-session',
  /** Telemetry store generation — see `TelemetryEpochSingleton`. */
  telemetryEpoch: 'telemetry-epoch',
  /** Latest technical FAILURES, in order — local diagnostics, never network. */
  telemetryRecent: 'telemetry-recent',
  /**
   * Observed server instance identity: epoch + historical ceiling of accepted write counter.
   * Persisted, not memory-only — a refresh must not erase the finding that we talk to another server.
   */
  syncServerIdentity: 'sync-server-identity',
} as const

/** Stable identity of the physical WORKSTATION (LWW tie-break, provenance). */
export interface DeviceSingleton {
  key: typeof SINGLETON.device
  deviceId: string // UUID v4, generated on first start, persistent
  createdAt: string
  label?: string // optional readable name ("Front desk PC1")
  /**
   * The facility's number for this workstation, handed out by the server at its first sign-in: its
   * receipts are numbered in the series `P<number>`. Absent until then.
   */
  stationNo?: number
}

/** SITE configuration (health center). One per deployment (MVP mono-site). */
export interface SiteSingleton {
  key: typeof SINGLETON.site
  siteId: string // UUID v4
  name: string // display name, e.g. "CSCOM Test"
  codePrefix: string // readable ID prefix, e.g. "CSK"
  createdAt: string
  enrolledBy: string // userId of first caregiver
  /**
   * Center contact details for PRINTED document headers (reports, certificates…). Optional: header
   * shows only what is filled (graceful degradation). No patient data — center information only.
   */
  address?: string
  city?: string
  phone?: string
  /** WGS84 decimal degrees for the public directory map. Always a pair. */
  latitude?: number
  longitude?: number
  /** ANC schedule: FANC-4 (default) or WHO 2016 8 contacts. */
  cpnSchedule?: 'FANC4' | 'WHO8'
  /** Gestation length in days: 280 (WHO 40 weeks, default) or 287 (FR 41 weeks). */
  termDays?: 280 | 287
  /** Clinical programs enabled on this site (embedded catalog). */
  enabledPrograms?: ProgramId[]
  /**
   * Operator has checked the facility's documents. Absent on older local rows → treated as
   * unverified so the public door stays closed until a fresh login refreshes it from the server.
   */
  verified?: boolean
  /**
   * Operator entitlements. Absent `moduleEntitlements` keeps the historical consultation
   * practice; `'explicit'` runs only the modules turned on in `moduleFlags`.
   */
  moduleFlags?: Partial<Record<ModuleId, boolean>>
  moduleEntitlements?: 'explicit'
  /** Security toggles — mirrored from server on join/login; admin can patch locally + server. */
  security?: SiteSecuritySettings
  /**
   * Facility default UI locale for workstations that have never chosen a language.
   * User choice in Account → Language always wins. Deploy `DEFAULT_LOCALE` applies when this is unset.
   */
  defaultLocale?: 'fr' | 'en'
  /**
   * DHIS2 SNIS-export mapping — deployment-specific org-unit / dataset / dataElement UIDs. Synced
   * through the site-config server home like the rest of this row.
   */
  dhis2Mapping?: Dhis2Mapping
  /**
   * Visible agenda window — whole hours, `agendaStartHour < agendaEndHour`, both set or both
   * absent (the write paths enforce the pair). Absent = product default 07–20. Per-site operational
   * data like tariffs: a night-shift or early-vaccination facility sets its own hours.
   * Synced through the site-config server home like the rest of this row.
   */
  agendaStartHour?: number
  agendaEndHour?: number
  /** IANA time zone the server reads the facility's wall clock in. Server-homed. */
  timeZone?: string
  /** Country calling code (`+223`) a local phone number gets. Server-homed. */
  callingCode?: string
  /** What the country calls its national identity number; absent or empty, the NINA. Server-homed. */
  nationalIdName?: string
  /** The currency the facility counts in (ISO 4217); absent, XOF. Server-homed, never changed. */
  currency?: string
  /** How the facility opens itself to patients (`bookingPolicy.ts`). Server-homed. */
  booking?: BookingPolicy
  /** Its text-message settings: whether it sends, when, and its texts (`sms.ts`). Server-homed. */
  sms?: SmsSettings
}

/** Persistent HLC state (sort authority). Read/written IN each write transaction. */
export interface HlcSingleton {
  key: typeof SINGLETON.hlc
  state: HlcState
}

/**
 * PIN login anti-brute-force state (hardening §7.2) — consecutive failures + lock per user. LOCAL
 * workstation bookkeeping, never synced. Shape inlined here (no import from `auth/lockout`) to avoid
 * a cycle.
 */
export interface AuthLockoutSingleton {
  key: typeof SINGLETON.authLockout
  map: Record<string, { failed: number; lockedUntil?: number }>
}

/**
 * Site key vault (at-rest encryption). NEVER contains cleartext DEK: only DEK WRAPPED under
 * each caregiver PIN + recovery key. LOCAL to workstation, never synced (each workstation provisions
 * its own DEK copy).
 */
export interface VaultSingleton {
  key: typeof SINGLETON.vault
  data: VaultData
  /** The facility key vault version on the server this copy last matched. */
  serverVersion?: number
  /**
   * Entries changed here since the last publication — member ids, `'recovery'`, or `'*'` for a
   * vault the server has never seen. Cleared when the server holds them.
   */
  dirty?: string[]
}

/** Incremental pull cursors — local to workstation, never synced. */
export interface SyncPullSingleton {
  key: typeof SINGLETON.syncPull
  /** Max HLC received from server per entity type (`updated_at_hlc > cursor` on next pull). */
  cursors: Partial<Record<string, string>>
  /**
   * Last change number received per entity type (`change_seq > cursor` on next pull). Used instead
   * of `cursors` with a server that numbers its changes. Absent reads as 0: everything is pulled
   * once more, which also brings what the HLC cursor had skipped.
   */
  seqCursors?: Partial<Record<string, number>>
  /**
   * Cursor on the ERASURE FEED (`entity_purges.seq`) — a server BIGSERIAL, not an HLC.
   *
   * Separate from `cursors` on purpose: those are per-entity-type HLC watermarks used for a
   * last-write-wins merge, this one indexes an ordered list of administrative deletions that are
   * applied unconditionally. Absent on a workstation that has never pulled the feed, which reads
   * as 0 — the whole feed, which is the safe direction.
   */
  purgeSeq?: number
}

export interface DemoSeedSingleton {
  key: typeof SINGLETON.demoSeed
  version: number
  loadedAt: string
}

export interface DemoAccountsSingleton {
  key: typeof SINGLETON.demoAccounts
  version: number
  loadedAt: string
}

/** Audit push cursor to central server (max sent accessLog seq). */
export interface AuditPushSingleton {
  key: typeof SINGLETON.auditPush
  lastSeq: number
}

/**
 * Trace of last encrypted backup exported from THIS workstation. Local, never synced: a backup
 * protects the device that produced it. Used to measure what is protected nowhere (`domain/backupRisk.ts`)
 * — hence the need for the timestamp, and only it.
 */
export interface BackupSingleton {
  key: typeof SINGLETON.backup
  lastBackupAt: string
}

/**
 * Tab session lifetime, to distinguish CLEAN shutdown from abrupt cutoff.
 *
 * `cleanExit` is set on `pagehide` (the only reliable event on Android — `beforeunload` does not fire
 * when the system kills the tab). On next start, a previous session WITHOUT `cleanExit` means the app
 * never said goodbye: browser crash or power outage. In the target context, that is the highest-value
 * signal.
 *
 * The flag is consumed by being OVERWRITTEN on next start: a cutoff is counted once, but two
 * successive cutoffs count as two.
 */
export interface TelemetrySessionSingleton {
  key: typeof SINGLETON.telemetrySession
  startedAt: string
  /** Periodic heartbeat: measures how long the session ran before death. */
  lastHeartbeatAt: string
  cleanExit: boolean
}

/**
 * Telemetry store generation, regenerated on each create or reset.
 *
 * Without it, server merge (`count = GREATEST(old, new)`) would HIDE all activity after a local purge:
 * counter restarts at 0 and stays invisible until it exceeds its historical max. We would under-report
 * crashes precisely on the workstation that crashed badly enough to lose its database — fail-open on
 * the very metric we build.
 */
export interface TelemetryEpochSingleton {
  key: typeof SINGLETON.telemetryEpoch
  epoch: string
}

/**
 * Latest technical FAILURES, in the order they occurred.
 *
 * Counters say THAT it crashes, never in what sequence. This ring buffer renders the sequence —
 * "sync failure, then Prescription screen crash" — which is what we actually read to diagnose.
 *
 * ⚠️ It NEVER leaves the network, and that is what allows detail: read on THIS workstation under
 * `admin:sync`, export goes through a human who reads it first (same rationale as backup). No PHI
 * nonetheless — same events with a closed vocabulary.
 *
 * Only FAILURES enter, not module opens: database opens in strict durability, so each write forces
 * disk flush. Failures are rare by nature, making cost zero in normal operation — precisely when it
 * must cost nothing.
 */
export interface TelemetryRecentSingleton {
  key: typeof SINGLETON.telemetryRecent
  events: { at: string; code: string; module?: string; errorName?: string }[]
}

/**
 * Observed server instance identity.
 *
 * `maxAcceptedChanges` is a HISTORICAL ceiling, never the last seen value: otherwise a workstation
 * that observes a rollback would adopt it and forget on the next comparison.
 */
export interface SyncServerIdentitySingleton extends RememberedServerIdentity {
  key: typeof SINGLETON.syncServerIdentity
  /** Last verdict, persisted: a page reload does not erase an established divergence. */
  verdict: ServerIdentityVerdict
  /** First observation — operator will ask "since when?". */
  divergedAt?: string
}

export type Singleton =
  | DeviceSingleton
  | SiteSingleton
  | HlcSingleton
  | AuthLockoutSingleton
  | VaultSingleton
  | SyncPullSingleton
  | DemoSeedSingleton
  | DemoAccountsSingleton
  | AuditPushSingleton
  | BackupSingleton
  | TelemetrySessionSingleton
  | TelemetryEpochSingleton
  | TelemetryRecentSingleton
  | SyncServerIdentitySingleton

/** Readable ID sequence counter, scoped (site, series, year). Atomically incremented. */
export interface ReadableIdCounter {
  key: string // `${siteId}:${yy}` for the legacy facility-wide counter; a series names itself in its key
  next: number // next sequence to allocate (≥ 1)
}

export function counterKey(siteId: string, yy: number): string {
  return `${siteId}:${String(yy).padStart(2, '0')}`
}

export const CODE_PREFIX_MIN = 2
export const CODE_PREFIX_MAX = 5

/**
 * SANITIZES entered prefix: uppercase A–Z letters, truncated to {@link CODE_PREFIX_MAX}. Does NOT
 * enforce minimum (otherwise character-by-character entry would be cleared on the 1st character) —
 * floor {@link CODE_PREFIX_MIN} is validated at enrollment via {@link isValidCodePrefix}.
 */
export function sanitizeCodePrefix(raw: string): string {
  const cleaned = raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
  return cleaned.slice(0, CODE_PREFIX_MAX)
}

/** True if sanitized prefix respects documented length (2 to 5 letters). */
export function isValidCodePrefix(raw: string): boolean {
  const cleaned = sanitizeCodePrefix(raw)
  return cleaned.length >= CODE_PREFIX_MIN && cleaned.length <= CODE_PREFIX_MAX
}

const SEQ_RADIX = 36
const SEQ_MIN_WIDTH = 4

/**
 * Deterministic check character over the readable-ID body. Detects **all** single-character
 * substitutions **and all** adjacent transpositions (the most frequent hand-copy errors) via an
 * order-36 Damm quasigroup — see {@link dammChecksum}. The character it returns spans the
 * full `[0-9A-Z]` range; a misread check character fails validation (re-key), never a silent accept.
 */
export function readableIdCheckChar(payload: string): string {
  return dammChecksum(payload)
}

/**
 * Stable readable ID: `PREFIX-YYSEQCHK`.
 * - PREFIX: site code (2–5 letters);
 * - YY: allocation year on 2 digits;
 * - SEQ: uppercase base-36 sequence, ≥ 4 chars — the issuing workstation's block,
 *   see {@link stationSequence} (up to ~1.6M/year per workstation);
 * - CHK: 1 check character (Damm order-36 — catches every substitution AND every adjacent
 *   transposition; may be any `[0-9A-Z]`).
 * The STRUCTURE (prefix, year, sequence, one check character) is stable and affects field readability
 * and uniqueness. Do not change it retroactively once IDs are printed and circulated.
 */
export function formatReadableId(codePrefix: string, yy: number, seq: number): string {
  const yyStr = String(yy % 100).padStart(2, '0')
  const seqStr = seq.toString(SEQ_RADIX).toUpperCase().padStart(SEQ_MIN_WIDTH, '0')
  const payload = `${codePrefix}${yyStr}${seqStr}`
  return `${codePrefix}-${yyStr}${seqStr}${readableIdCheckChar(payload)}`
}

/**
 * How many record numbers one series issues in a year: the four base-36 places of the sequence
 * (36^4 = 1 679 616).
 */
export const SERIES_CAPACITY = SEQ_RADIX ** SEQ_MIN_WIDTH

/**
 * The sequence of the `n`-th record number a workstation issues in a year.
 *
 * Each workstation counts in a block of its own, `stationNo × SERIES_CAPACITY + n`: written in base
 * 36, the station number leads and the workstation's own count fills the four places after it
 * (station 2, first record → `20001`, so `CDB-2620001K`). Two workstations registering offline can
 * therefore never issue the same number, and the `PREFIX-YYSEQCHK` structure and its check character
 * stay as they are. Station 0 is the facility-wide counter every number came from before: a number
 * already printed keeps its meaning, and a workstation the server has not numbered yet keeps using it.
 *
 * A count that would leave the block throws instead of spilling into the next workstation's numbers.
 */
export function stationSequence(stationNo: number, n: number): number {
  if (!Number.isSafeInteger(stationNo) || stationNo < 0) {
    throw new RangeError('A station number is a non-negative integer.')
  }
  if (!Number.isSafeInteger(n) || n < 1 || n >= SERIES_CAPACITY) {
    throw new RangeError('This workstation has issued every record number of its series this year.')
  }
  return stationNo * SERIES_CAPACITY + n
}

/**
 * Reserved DISPLAY prefix for a record whose identity is provisional (`Patient.provisionalIdentity`,
 * §7.1): "PROV" reads as "provisoire" on a French screen and "provisional" on an English one. It
 * marks the identifier on screen as belonging to a record whose identity is not yet confirmed.
 *
 * The decorated form can never be taken for a stored id. A stored id carries a single hyphen and
 * two year digits right after it ({@link formatReadableId}); the decorated form carries two hyphens
 * and the site's letters after the first one, so it never parses ({@link parseReadableId} returns
 * null) and never equals an id a site whose own code is `PROV` has issued.
 */
export const PROVISIONAL_READABLE_ID_PREFIX = 'PROV-'

/**
 * DISPLAY-ONLY decoration of a readable ID: prepends {@link PROVISIONAL_READABLE_ID_PREFIX} when the
 * record's identity is provisional. It NEVER touches the stored `readableId`, its fixed
 * `PREFIX-YYSEQCHK` structure, or its check character ({@link formatReadableId}): the value
 * is computed at render and never parsed back — {@link parseReadableId} only ever sees the undecorated
 * stored id. Clearing the `provisionalIdentity` flag (reconciliation) makes the same id render plain
 * again, with no rewrite. Idempotence is not assumed: only ever call it on a stored id, never on its
 * own output.
 */
export function formatDisplayReadableId(readableId: string, provisionalIdentity?: boolean): string {
  return provisionalIdentity ? `${PROVISIONAL_READABLE_ID_PREFIX}${readableId}` : readableId
}

/** Parsed readable ID components, plus check character verdict. */
export interface ParsedReadableId {
  codePrefix: string // site prefix (2–5 A–Z letters)
  yy: number // allocation year (00–99)
  seq: number // decoded sequence (base-36 → integer)
  check: string // check character as entered
  valid: boolean // true if recalculated check matches (no typo detected)
}

/**
 * Structural form of a readable ID: `PREFIX-YYSEQCHK` (see {@link formatReadableId}). Base-36 sequence
 * (0-9A-Z, ≥ 4); check is the LAST character of the body. Greedy sequence yields one character to
 * the check group via `$` anchor.
 */
const READABLE_ID_RE = /^([A-Z]{2,5})-(\d{2})([0-9A-Z]{4,})([0-9A-Z])$/

/** Puts entered readable ID in canonical form (trimmed edges, uppercase) before parsing. */
function normalizeReadableId(raw: string): string {
  return raw.trim().toUpperCase()
}

/**
 * Parses a readable ID into components and verifies its check character. Returns `null` if the string
 * is NOT readable-ID-shaped (e.g. a name) — distinguishing "not an identifier" from "mis-copied
 * identifier" (`valid: false`). Tolerates case and edge spaces; internal format stays FIXED (see
 * {@link formatReadableId}).
 */
export function parseReadableId(raw: string): ParsedReadableId | null {
  const m = READABLE_ID_RE.exec(normalizeReadableId(raw))
  if (!m) return null
  const [, codePrefix, yyStr, seqStr, check] = m
  const payload = `${codePrefix}${yyStr}${seqStr}`
  return {
    codePrefix,
    yy: Number.parseInt(yyStr, 10),
    seq: Number.parseInt(seqStr, SEQ_RADIX),
    check,
    valid: readableIdCheckChar(payload) === check,
  }
}

/**
 * True if input has readable ID SHAPE (regardless of check). Used in search bar to distinguish
 * "user is typing a record number" from "user is typing a name".
 */
export function looksLikeReadableId(raw: string): boolean {
  return READABLE_ID_RE.test(normalizeReadableId(raw))
}

/**
 * True if readable ID is well formed AND check character matches (likely copied without typo). A single
 * character substitution, an adjacent transposition of two distinct characters, or a wrong check
 * character ⇒ `false` — the check character ({@link readableIdCheckChar}) is an order-36 Damm checksum
 * that detects all of these.
 */
export function isValidReadableId(raw: string): boolean {
  return parseReadableId(raw)?.valid === true
}
