/**
 * Client telemetry vocabulary — the CLOSED word list a workstation is allowed to say.
 *
 * WHY A CLOSED VOCABULARY RATHER THAN REDACTION. In a medical record, the metadata IS
 * often the data: error messages interpolate entity UUIDs, which join back to `entities.id` on the server. Scrubbing a free-form string
 * removes punctuation, not meaning — `TraoreAwaNotFound` survives any normalizer. So
 * nothing here is a free string: every dimension is a union, and what is not enumerated
 * cannot be emitted. That is a barrier, not a convention.
 *
 * WHY THIS LIVES IN api-contract AND NOT core. `apps/sync-api` does not depend on
 * `@kenelafia/core` — only on this package. A vocabulary defined in core would force the
 * server to restate the list, and two lists drift silently. Same reason `Role` lives here.
 *
 * These counters are PSEUDONYMOUS, not anonymous: deviceId + role + day identifies a
 * person in a solo practice. That is acceptable because the data never leaves the
 * establishment and reads require `admin:sync` — but calling it anonymous would be false.
 */

import type { ModuleId } from './modules.js'
import type { Role } from './rbac.js'

/**
 * Absent dimension. NEVER `undefined`/NULL: IndexedDB does not index null/undefined (such a
 * row would vanish from every composite-index query) and `ON CONFLICT` never matches NULL
 * (the upsert would insert duplicates instead of incrementing).
 */
export const TELEMETRY_NONE = '-'
export type TelemetryNone = typeof TELEMETRY_NONE

/** How the document was entered. Fallback only — reload has three indistinguishable causes. */
export type NavigationKind = 'reload' | 'navigate' | 'back_forward' | 'unknown'

/** Wall-clock buckets. A "slow" counter with a hardcoded threshold is not actionable. */
export type DurationBucket = 'lt1s' | '1to3s' | '3to10s' | 'gte10s'

/**
 * The prescription safety rule behind an alert: the kinds of `checkPrescriptionSafety`'s findings,
 * which the domain package pins to this list at compile time. Counted per rule so that the override
 * rate of one rule (the alert people learn to click through) is not hidden in the average.
 */
export const TELEMETRY_SAFETY_RULES = [
  'allergy-direct',
  'allergy-class',
  'duplicate-ingredient',
  'unverifiable',
  'dose-high',
  'dose-low',
  'dose-below-min-age',
  'dose-unverifiable',
  'pregnancy-contraindicated',
  'pregnancy-unverifiable',
  'interaction',
] as const
export type TelemetrySafetyRule = (typeof TELEMETRY_SAFETY_RULES)[number]

export function isTelemetrySafetyRule(raw: unknown): raw is TelemetrySafetyRule {
  return typeof raw === 'string' && (TELEMETRY_SAFETY_RULES as readonly string[]).includes(raw)
}

/**
 * Browser engine, bucketed. NEVER the raw user-agent: it is a fingerprint, and some
 * Android ROMs put the device name in it.
 */
export type BrowserEngine = 'chromium' | 'firefox' | 'webkit' | 'samsung' | 'other'

/** What happened. One code = one stable meaning, forever. */
export type TelemetryCode =
  // Lifecycle
  | 'app.start'
  | 'app.unclean_restart'
  | 'app.update_applied'
  | 'app.reload_requested'
  /** A patient chart could not be decrypted while building the search index; it silently vanishes
   * from search until counted. A closed counter; never a patient id. */
  | 'patient.index_unreadable'
  /** Rebuilding the search index after a pull failed: a patient registered elsewhere stays
   * unfindable here until the next pull. A closed counter; never a patient id. */
  | 'patient.index_refresh_failed'
  /** Linking an appointment to its visit failed; the day's register keeps showing the patient as
   * waiting. A closed counter; never an id. */
  | 'appointment.visit_link_failed'
  /** A pathway transition rule threw while closing a visit (the consultation still saves — rule
   * application is best-effort). A closed counter; never a patient id or a state. */
  | 'pathway.rules_failed'
  // Failures
  | 'error.unhandled'
  | 'error.rejection'
  | 'error.boundary'
  // Sync
  | 'sync.push_failed'
  | 'sync.pull_failed'
  | 'sync.forbidden'
  /** A pull refused records whose `schemaVersion` this build cannot read — a peer runs a newer
   * app version. Only updating this workstation clears it, unlike a retry or a fresh login. */
  | 'sync.schema_incompatible'
  /** An attachment blob upload/download failed in a sync cycle (metadata may still sync; imaging
   * bytes stay pending). Makes "green sync, missing X-ray" visible without naming an attachment. */
  | 'sync.attachment_failed'
  /** A pull applied one or more peer rows (or a purge) this cycle, so the UI refresh that follows
   * is measurable. Bare counter — no entity id, no patient. */
  | 'sync.applied'
  /** A sync cycle finished CLEANLY: no push rejection, no attachment error, no swallowed audit
   * failure. The positive half of the completed/partial/failed outcome taxonomy — failure counters
   * alone have no denominator to tell "sync works here" from. Bare counter. */
  | 'sync.completed'
  /** A sync cycle finished with SOFT failures (a push rejection, attachment error, or audit push
   * that failed without throwing). The degraded class of the outcome taxonomy, counted at the cycle
   * level so a partial-sync RATE is answerable. Bare counter. */
  | 'sync.partial'
  // Resources
  | 'perf.screen_slow'
  | 'storage.quota_low'
  // Usage
  | 'module.opened'
  /** A workstation finished provisioning a NEW facility (site, first admin and vault written).
   * The adoption funnel's entry point; emitted only on the create-new-site path, not on joining
   * an existing one. Bare counter — no site id, no name, no role. */
  | 'enrollment.completed'
  // Self-observation — telemetry must be able to report its own failure
  | 'telemetry.push_failed'
  | 'telemetry.dropped'
  /** A change-log patch could not be sealed after its write transaction, so it stays on disk in
   * CLEARTEXT. The seal runs outside the transaction and cannot abort the already-done write, so
   * counting the leak is the only honest option left. */
  | 'audit.seal_failed'
  /** Access-journal push threw before any server response — counted, never blocks clinical sync. */
  | 'audit.push_failed'
  /** The access journal failed to record an access. Audit writes never interrupt the care flow
   * (`accessLog.ts`), so a drop must be counted instead of vanishing silently. */
  | 'audit.write_failed'
  /** The server accepted an access-journal batch only in part (some entries `rejected` or
   * `failed`). The push cursor is HELD when anything failed and those entries are re-sent next
   * round; this makes the incompleteness visible. A closed counter — never an entry, never PHI. */
  | 'audit.push_incomplete'
  /** The server could not verify the declared author of a pushed read against the token holder —
   * a shared-workstation attribution signal. A closed counter — no ids, no PHI. */
  | 'audit.identity_unattested'
  /** A credential change was stored locally but never reached the server. Credentials never cross
   * the sync wire (only the direct facility push delivers a password hash), so when that push
   * fails the server keeps the OLD hash while the caregiver has been told it changed. */
  | 'auth.credential_push_failed'
  /** A facility key-vault change (member added, password reset) could not reach the server this
   * cycle; until it lands, that member cannot open the facility's records elsewhere. */
  | 'sync.key_vault_publish_failed'
  // Clinical safety barriers
  /** A blocking safety finding held a prescription from being issued as drafted. Counted at the
   * two places the barrier is met — the prescribing screen and `repo/prescriptions.ts` — but one
   * episode reaches only one of them, so they share a code. */
  | 'prescription.safety_blocked'
  /** A blocking finding was overridden with a written reason. Also recorded in the sealed access
   * journal, which is not duplication: that journal names a patient and does not expire, this
   * counter does neither — a rate needs numerator and denominator in the same store. */
  | 'prescription.safety_overridden'
  /** A non-blocking finding (duplicate ingredient, unverifiable line) was presented. Advisory
   * findings stop nothing and so left no trace before this — exactly the pattern that becomes
   * alert fatigue if nobody counts it. */
  | 'prescription.safety_warning'

/** Dimensions a code is allowed to carry. */
export type TelemetryDimension = 'module' | 'role' | 'errorName' | 'duration' | 'navigation' | 'rule'

/**
 * Which dimensions each code carries — this is what actually bounds the volume.
 *
 * A naive cartesian product (codes x modules x roles) is ~6700 rows/day/workstation:
 * bounded in theory, unusable in practice. It is also WRONG: `role` is meaningless for
 * `app.unclean_restart` (at boot there is no session, so no role is known), and `module`
 * is meaningless for `sync.push_failed`. Declaring dimensions per code drops the real
 * cardinality by an order of magnitude and makes an undeclared dimension a type error.
 */
export const TELEMETRY_DIMENSIONS: Record<TelemetryCode, readonly TelemetryDimension[]> = {
  'app.start': ['navigation'],
  'app.unclean_restart': ['duration'],
  'app.update_applied': [],
  'app.reload_requested': ['module', 'role'],
  'patient.index_unreadable': [],
  'patient.index_refresh_failed': ['errorName'],
  'appointment.visit_link_failed': ['errorName'],
  // Bare counter: no dimension at all. Neither the patient, the programme nor the state may leave
  // the workstation on this channel — the count alone says "the rule engine is broken".
  'pathway.rules_failed': [],
  'error.unhandled': ['errorName'],
  'error.rejection': ['errorName'],
  'error.boundary': ['errorName', 'module', 'role'],
  'sync.push_failed': ['errorName'],
  'sync.pull_failed': ['errorName'],
  'sync.forbidden': ['role'],
  'sync.schema_incompatible': [],
  'sync.attachment_failed': [],
  'sync.applied': [],
  // Outcome-class counters: bare, so the completed/partial/failed distribution stays PHI-free
  // and a single aggregated row per class per day.
  'sync.completed': [],
  'sync.partial': [],
  'perf.screen_slow': ['module', 'duration'],
  'storage.quota_low': [],
  'module.opened': ['module', 'role'],
  // Funnel entry: a bare counter. A facility identifier or the enrolling role would be both PHI
  // and sovereignty-sensitive; the milestone alone is what the adoption denominator needs.
  'enrollment.completed': [],
  'telemetry.push_failed': ['errorName'],
  'telemetry.dropped': [],
  'audit.seal_failed': ['errorName'],
  'audit.push_failed': ['errorName'],
  'audit.write_failed': ['errorName'],
  'audit.push_incomplete': [],
  'audit.identity_unattested': [],
  'auth.credential_push_failed': ['errorName'],
  'sync.key_vault_publish_failed': ['errorName'],
  // `role` and nothing else: alert fatigue is a property of a job, not of a screen or a browser —
  // a nurse and a physician meet different barriers at different rates. `module` would be constant
  // (always `prescription`) and would only widen the key space.
  // `rule` too, one count per rule met in an episode: the override rate is read per rule.
  'prescription.safety_blocked': ['role', 'rule'],
  'prescription.safety_overridden': ['role', 'rule'],
  'prescription.safety_warning': ['role', 'rule'],
}

/**
 * Exception names the wire may carry. Anything else collapses to `Other`.
 *
 * Deliberately an allowlist, not a sanitizer: even if a dynamic error name were ever introduced,
 * it could not reach the store. A new error class simply reports as `Other` until listed here —
 * that degrades information, never safety.
 */
export const KNOWN_ERROR_NAMES = [
  // Native / platform
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'DOMException',
  'AbortError',
  'QuotaExceededError',
  'SecurityError',
  'NetworkError',
  // Dexie / IndexedDB
  'ConstraintError',
  'DataError',
  'DataCloneError',
  'BulkError',
  'DatabaseClosedError',
  'VersionError',
  'UpgradeError',
  'NotFoundError',
  'TransactionInactiveError',
  // Repo-defined (grep "this.name = ")
  'AllergenLabelRequiredError',
  'AlreadyEnrolledError',
  'AttachmentTooLargeError',
  'BackupDecryptError',
  'BillingError',
  'ConsultTariffMissingError',
  'DemoBootstrapError',
  'DispenseBillingPatientMismatchError',
  'DurabilityAssertionError',
  'EmptyAttachmentError',
  'EmptyPrescriptionError',
  'EmptyReportError',
  'EncounterAlreadyBilledError',
  'EntityNotFoundError',
  'ExprError',
  'FacilityHttpError',
  'FacilityLoginError',
  'ForbiddenError',
  'InjectedFaultError',
  'InsufficientStockError',
  'InvalidDispenseQuantityError',
  'InvalidLineIndexError',
  'LineFullyDispensedError',
  'NothingToBillError',
  'OngoingPregnancyExistsError',
  'OverDispenseError',
  'PlatformHttpError',
  'PrescriptionNotDispensableError',
  'PrescriptionNotFoundError',
  'ReadForbiddenError',
  'ReasonRequiredError',
  'ReportAlreadyAmendedError',
  'ReportAlreadyCoSignedError',
  'ReportNotDraftError',
  'ReportNotFinalError',
  'SealedRecordLockedError',
  'SelfCoSignError',
  'StaleWriteError',
  'SyncHttpError',
  'SyncTimeoutError',
  'UnknownAllergenError',
  'UnsupportedAttachmentTypeError',
  'VaultLockedError',
  // Catch-all
  'Other',
] as const

export type ErrorNameBucket = (typeof KNOWN_ERROR_NAMES)[number]

const KNOWN_ERROR_NAME_SET: ReadonlySet<string> = new Set(KNOWN_ERROR_NAMES)

/**
 * Map an arbitrary exception name onto the closed set. Unknown -> `Other`.
 * The ONLY sanctioned way to derive `errorName`; never pass a raw string through.
 */
export function toErrorNameBucket(raw: unknown): ErrorNameBucket {
  if (typeof raw !== 'string') return 'Other'
  return KNOWN_ERROR_NAME_SET.has(raw) ? (raw as ErrorNameBucket) : 'Other'
}

/** Runtime membership check — the server trusts nothing the client sends. */
export function isTelemetryCode(raw: unknown): raw is TelemetryCode {
  return typeof raw === 'string' && Object.hasOwn(TELEMETRY_DIMENSIONS, raw)
}

// ─────────────────────────────────────────────────────────────────────────────
// Wire shape — what a workstation may send to its establishment's server.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One aggregated counter on the wire.
 *
 * Every dimension is a closed union or the `'-'` sentinel, except `epoch`, `appVersion` and
 * `engine`, which are not enumerable in advance; the validator pins each of those to a narrow
 * format (a UUID, a version, `engine-major`) so they cannot smuggle a free string in.
 */
export interface TelemetryCounterWire {
  epoch: string
  /** Local calendar day of the workstation, `YYYY-MM-DD`. Clamped server-side. */
  day: string
  code: TelemetryCode
  module: ModuleId | TelemetryNone
  /**
   * Role active when the event was counted, or `'-'`. SELF-DECLARED, not authenticated: a shared
   * workstation changes hands between shifts, so the current session's role (`auth.ts`) is not
   * necessarily the one active when the counter was incremented. Never read as proof of who did
   * anything.
   */
  role: Role | TelemetryNone
  errorName: ErrorNameBucket | TelemetryNone
  duration: DurationBucket | TelemetryNone
  navigation: NavigationKind | TelemetryNone
  /** The safety rule of a prescription alert, or `'-'`. Absent from a workstation older than it. */
  rule?: TelemetrySafetyRule | TelemetryNone
  appVersion: string
  engine: string
  count: number
}

export interface TelemetryPushRequest {
  counters: TelemetryCounterWire[]
}

export interface TelemetryPushResponse {
  accepted: number
  /** Counters refused because their day is implausible — a workstation clock far off. */
  skipped: number
  serverTime: string
}

/**
 * One establishment-wide counter as `GET /sync/telemetry` serves it (`admin:sync`): every
 * workstation's rows for one day and dimension set, summed by the server. Fewer dimensions than
 * {@link TelemetryCounterWire} on purpose — the read groups by what an administrator reads.
 */
export interface TelemetryEstablishmentCounter {
  day: string
  code: string
  module: string
  role: string
  errorName: string
  count: number
}

/**
 * The prescription alerts of the last 30 days, per rule, summed over every workstation: how often a
 * rule blocked a draft, how often a blocked prescription was issued anyway, how often it warned.
 */
export interface TelemetrySafetyRuleSummary {
  rule: TelemetrySafetyRule
  blocked: number
  overridden: number
  warned: number
}

export interface TelemetryCountersResponse {
  counters: TelemetryEstablishmentCounter[]
  /** Absent from a server older than it. */
  safetyRules?: TelemetrySafetyRuleSummary[]
}

/** Counters per request. Generous: a day of counters is dozens of rows, not thousands. */
export const TELEMETRY_PUSH_MAX_COUNTERS = 500

/** A single counter cannot legitimately exceed this in one local day. */
export const TELEMETRY_MAX_COUNT = 1_000_000

export const TELEMETRY_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
/**
 * Semver-ish, the `sha-<40 hex>` an image published without a release carries (`images.yml`), and
 * the `unknown` marker a build without injection reports.
 */
export const TELEMETRY_APP_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/
/** `${engine}-${major}` and nothing else — never a raw user-agent. */
export const TELEMETRY_ENGINE_PATTERN = /^(chromium|firefox|webkit|samsung|other)-\d{1,4}$/

/** Exhaustiveness gates: adding a variant without listing it here fails the BUILD. */
const DURATION_BUCKET_SET: Record<DurationBucket, true> = {
  lt1s: true,
  '1to3s': true,
  '3to10s': true,
  gte10s: true,
}

const NAVIGATION_KIND_SET: Record<NavigationKind, true> = {
  reload: true,
  navigate: true,
  back_forward: true,
  unknown: true,
}

export function isDurationBucket(raw: unknown): raw is DurationBucket {
  return typeof raw === 'string' && Object.hasOwn(DURATION_BUCKET_SET, raw)
}

export function isNavigationKind(raw: unknown): raw is NavigationKind {
  return typeof raw === 'string' && Object.hasOwn(NAVIGATION_KIND_SET, raw)
}

export function isKnownErrorName(raw: unknown): raw is ErrorNameBucket {
  return typeof raw === 'string' && KNOWN_ERROR_NAME_SET.has(raw)
}
