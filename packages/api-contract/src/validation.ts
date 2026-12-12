/**
 * RUNTIME validation of the sync contract — the server's network boundary.
 *
 * Why: the server receives these objects over the wire. TypeScript types
 * (`PushChangesRequest`…) do NOT exist at runtime — `c.req.json<PushChangesRequest>()`
 * is a mere ASSERTION, erased at compile time. Without real validation, a malformed
 * (but authenticated) message would crash the server or write corrupted rows. This is
 * health data: never trust an unvalidated input.
 *
 * Choice: a HAND-WRITTEN validator, no dependency, consistent with the rest of the
 * project. The contract is small and stable; validation.test.ts covers the edge cases,
 * adversarial ones included. Boot-time env validation uses Zod in sync-api only
 * — keeping Zod out of this package protects the PWA weight budget.
 *
 * RULE: a rejection names a field PATH (`changes[2].hlc`) and a stable code — NEVER a
 * VALUE. `patch` can hold patient data, and a rejection reason travels to the client and
 * into logs.
 *
 * Rejections are fail-fast: the first bad field ends the pass, reported as a single-entry
 * `errors` array. The shape allows several — collecting them all would only change this
 * file, not the contract.
 */

import type {
  BootstrapAdminInput,
  CreateSiteRequest,
  PlatformLoginRequest,
  UpdateSiteModulesRequest,
} from './platform.js'
import { CREATE_SITE_SMS_CREDIT_MAX } from './platform.js'
import { validateSiteSubscription } from './commercial.js'
import { isCurrency } from './money.js'
import { isTimeZone } from './wallClock.js'
import { accountPasswordIssue, type AccountPasswordIssue } from './password.js'
import type {
  EnrollRequest,
  EntityKind,
  FlowCategory,
  PushChangesRequest,
  WireChange,
  WriteOp,
} from './types.js'
import { userChangeContainsForbiddenCredential } from './sanitize.js'
import { isModuleId, parseSellableModuleOverrides } from './modules.js'
import { FIRST_ACCOUNT_ROLE, isRole } from './rbac.js'
import { isWellFormedHlc } from './merge.js'
import {
  TELEMETRY_APP_VERSION_PATTERN,
  TELEMETRY_DAY_PATTERN,
  TELEMETRY_ENGINE_PATTERN,
  TELEMETRY_MAX_COUNT,
  TELEMETRY_NONE,
  TELEMETRY_PUSH_MAX_COUNTERS,
  isDurationBucket,
  isKnownErrorName,
  isNavigationKind,
  isTelemetrySafetyRule,
  isTelemetryCode,
  type TelemetryCounterWire,
  type TelemetryPushRequest,
} from './telemetry.js'
import type { FieldError, ValidationErrorCode } from './problems.js'

/** Either the safely typed value, or the fields that were rejected (never a value). */
export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] }

// Allowed value sets. The `Record<X, true>` type FORCES compile-time exhaustiveness:
// if a union variant is added in types.ts without being listed here, the build fails.
export const SYNC_LIMITS = {
  /** Max changes per push batch (DoS guard). */
  maxChangesPerPush: 200,
  /** Hard cap for entity pull page size. */
  maxPullLimit: 1000,
  /** Default page size for entity pull. */
  defaultPullLimit: 500,
  /**
   * Max JSON body size (bytes) for the mutating sync routes, and the default ceiling every other
   * route inherits at the app level. This is the SSOT: routes and validators both read this one
   * value instead of each keeping a copy that could drift.
   */
  maxPushBodyBytes: 2 * 1024 * 1024,
} as const

/** Upper bound for a human device label ("Poste réception RDC"). Enforced on enrol and login. */
export const MAX_DEVICE_LABEL_LENGTH = 200

/**
 * Strict UUID **v4** — the version nibble must be `4`, not `[1-5]`.
 * Tightening rejects ONLY identifiers the system never generates: every UUID
 * source in the project is v4 by construction — client `newUuid()` (packages/core)
 * and server `randomUUID()` (Node). A v1 UUID would also be undesirable here:
 * it encodes the clock and MAC address of the issuing machine.
 */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const ENTITY_KIND_SET: Record<EntityKind, true> = {
  Patient: true,
  Pregnancy: true,
  Encounter: true,
  Observation: true,
  Consent: true,
  FormDefinition: true,
  FormResponse: true,
  Appointment: true,
  ImagingOrder: true,
  Prescription: true,
  AllergyIntolerance: true,
  StockItem: true,
  StockMovement: true,
  User: true,
  UserPolicy: true,
  DebugRecord: true,
  Tariff: true,
  Invoice: true,
  Payment: true,
  ClinicalReport: true,
  MedicalCertificate: true,
  Attachment: true,
  Procedure: true,
  Immunization: true,
  MedicationStatement: true,
  Delivery: true,
  Condition: true,
  ProgramEnrollment: true,
  ProgramStateTransition: true,
  UncodedTerm: true,
  ContactAttempt: true,
  PractitionerUnavailability: true,
  VisitMotive: true,
  PractitionerAgenda: true,
  PrescriptionTemplate: true,
  WaitlistEntry: true,
  CashClosing: true,
}
const WRITE_OP_SET: Record<WriteOp, true> = { create: true, update: true, delete: true }
const FLOW_CATEGORY_SET: Record<FlowCategory, true> = {
  demographic: true,
  clinical: true,
  config: true,
  financial: true,
  system: true,
  inventory: true,
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0
}
/**
 * A string that still says something once trimmed.
 *
 * For every field a human types and the server then STORES as identity — a site name, an account
 * name, a username. `isNonEmptyString` accepts `'   '`, and `validateCreateSiteRequest` trims for
 * storage AFTER validating, so whitespace passed the guard and landed as `''`: an establishment
 * with no name, created through the supported API and not repairable through it (`sites.name` is
 * NOT NULL but carries no emptiness constraint).
 */
function isNonBlankString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}
/**
 * Membership in a CLOSED vocabulary, declared as an object literal.
 *
 * Uses `Object.hasOwn`, not `in`: `in` is prototype-aware, so `'constructor'`, `'toString'`,
 * `'valueOf'` and `'hasOwnProperty'` would pass every vocabulary check and type as a legitimate
 * `EntityKind` / `FlowCategory` / `WriteOp` — exactly the arbitrary string this exists to keep out.
 */
function isDeclaredIn(set: Record<string, true>, raw: unknown): raw is string {
  return typeof raw === 'string' && Object.hasOwn(set, raw)
}
function isNonNegativeInteger(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0
}
function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}
/**
 * True UUID v4 — required for EVERY field stored in a PostgreSQL column of
 * type `uuid` (devices.id, entities.id, sync_received.change_id/device_id…).
 * Without this check, a malformed string crosses the network boundary and only
 * breaks AT THE DATABASE: 500 instead of 400, and the received VALUE gets copied
 * into logs by the PostgreSQL error message — two things this module exists
 * precisely to prevent. Client identifiers are always v4 (packages/core → newUuid()).
 */
export function isUuidV4(v: unknown): v is string {
  return typeof v === 'string' && UUID_V4.test(v)
}

/** Typed rejection: a field path plus a stable code the client can translate. */
function fail<T>(field: string, code: ValidationErrorCode): ValidationResult<T> {
  return { ok: false, errors: [{ field, code }] }
}

/** Validates a single change. `path` locates the error (e.g. `changes[3]`). */
function validateWireChange(input: unknown, path: string): ValidationResult<WireChange> {
  if (!isPlainObject(input)) return fail(path, 'validation.invalid_type')

  if (!isUuidV4(input.changeId)) return fail(`${path}.changeId`, 'validation.invalid_uuid_v4')
  if (!isDeclaredIn(ENTITY_KIND_SET, input.entityType)) {
    return fail(`${path}.entityType`, 'validation.unknown_value')
  }
  if (!isUuidV4(input.entityId)) return fail(`${path}.entityId`, 'validation.invalid_uuid_v4')
  if (!isDeclaredIn(FLOW_CATEGORY_SET, input.category)) {
    return fail(`${path}.category`, 'validation.unknown_value')
  }
  if (!isDeclaredIn(WRITE_OP_SET, input.op)) {
    return fail(`${path}.op`, 'validation.unknown_value')
  }
  if (!isNonNegativeInteger(input.version)) return fail(`${path}.version`, 'validation.invalid_integer')
  if (input.baseVersion !== null && !isNonNegativeInteger(input.baseVersion)) {
    return fail(`${path}.baseVersion`, 'validation.invalid_integer')
  }
  if (!isNonEmptyString(input.hlc)) return fail(`${path}.hlc`, 'validation.required')
  if (!isUuidV4(input.deviceId)) return fail(`${path}.deviceId`, 'validation.invalid_uuid_v4')
  // siteId stays a free string: sites.id column is TEXT (human-readable site id,
  // e.g. « cscom-banconi »), not a UUID.
  if (!isNonEmptyString(input.siteId)) return fail(`${path}.siteId`, 'validation.required')
  if (!isUuidV4(input.authorId)) return fail(`${path}.authorId`, 'validation.invalid_uuid_v4')
  if (!isNonEmptyString(input.wallClock)) return fail(`${path}.wallClock`, 'validation.required')
  if (!isStringArray(input.changedFields))
    return fail(`${path}.changedFields`, 'validation.invalid_type')
  if (!isPlainObject(input.patch)) return fail(`${path}.patch`, 'validation.invalid_type')

  const change = input as unknown as WireChange
  if (userChangeContainsForbiddenCredential(change)) {
    return fail(path, 'validation.forbidden_credential')
  }

  // All constraints satisfied: shape matches the contract.
  return { ok: true, value: input as unknown as WireChange }
}

/**
 * Validates a push request (batch of changes) received by the sync server.
 * An EMPTY batch (`changes: []`) is valid (nothing to apply).
 */
export function validatePushChangesRequest(input: unknown): ValidationResult<PushChangesRequest> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!isNonEmptyString(input.siteId)) return fail('siteId', 'validation.required')
  if (!isUuidV4(input.deviceId)) return fail('deviceId', 'validation.invalid_uuid_v4')
  if (!Array.isArray(input.changes)) return fail('changes', 'validation.invalid_type')
  if (input.changes.length > SYNC_LIMITS.maxChangesPerPush) {
    return fail('changes', 'validation.max_items')
  }

  for (let i = 0; i < input.changes.length; i++) {
    const result = validateWireChange(input.changes[i], `changes[${i}]`)
    if (!result.ok) return result
  }

  return { ok: true, value: input as unknown as PushChangesRequest }
}

/**
 * One access-audit event — a row of the regulatory journal (`access_audit`). Owned here so the
 * server route and the insert loop validate it against ONE definition instead of a hand-rolled
 * check in `sync/routes.ts` and a second in `sync/service.ts`.
 */
export interface AccessAuditEvent {
  id: string
  at: string
  userId: string
  action: string
  targetType?: string
  targetId?: string
  emergency?: boolean
  reason?: string
}

export interface AccessAuditBatch {
  events: AccessAuditEvent[]
}

/**
 * SHAPE validation for ONE audit event, run before the INSERT. `access_audit` types `id`,
 * `user_id`, `target_id` as UUID and `at` as TIMESTAMPTZ: a value PostgreSQL cannot
 * parse would, inside the batch transaction, poison every later statement — so the parse-risky
 * columns are validated here. TEXT columns (`action`, `target_type`, `reason`) cannot abort a
 * transaction and are only length-bounded to cap batch size. The server's insert loop calls this
 * per event so a single malformed one is dropped and COUNTED, never a whole batch rejected — which
 * is why the batch validator below proves only the envelope.
 */
export function isValidAuditEvent(ev: AccessAuditEvent): boolean {
  if (!ev || typeof ev !== 'object') return false
  if (typeof ev.id !== 'string' || !isUuidV4(ev.id)) return false
  if (typeof ev.userId !== 'string' || !isUuidV4(ev.userId)) return false
  if (typeof ev.action !== 'string' || ev.action.length === 0 || ev.action.length > 128) return false
  if (typeof ev.at !== 'string' || Number.isNaN(Date.parse(ev.at))) return false
  if (ev.targetId != null && (typeof ev.targetId !== 'string' || !isUuidV4(ev.targetId))) return false
  if (ev.targetType != null && (typeof ev.targetType !== 'string' || ev.targetType.length > 64)) {
    return false
  }
  if (ev.reason != null && (typeof ev.reason !== 'string' || ev.reason.length > 2000)) return false
  return true
}

/**
 * Validates the ENVELOPE of an access-audit batch (object with an `events` array). Per-event shape
 * is deliberately NOT checked here — the server drops and counts malformed events one by one inside
 * a SAVEPOINT so a client never loses a whole batch to one bad row. The `> maxChangesPerPush` cap
 * stays at the route, which answers it with its own `audit.batch_too_large` problem.
 */
export function validateAccessAuditBatch(input: unknown): ValidationResult<AccessAuditBatch> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!Array.isArray(input.events)) return fail('events', 'validation.invalid_type')
  return { ok: true, value: input as unknown as AccessAuditBatch }
}

/** Caps for the facility admin journal read / CSV export. */
export const ACCESS_AUDIT_QUERY_LIMITS = {
  default: 200,
  max: 500,
  exportMax: 10_000,
} as const

/**
 * Parse and validate query-string filters for `GET /facility/access-audit` (and the CSV export).
 * Accepts a flat string map (URLSearchParams). Unknown keys are ignored so a future client field
 * does not brick an older server — only known filters are type-checked.
 */
export function validateFacilityAccessAuditQuery(
  raw: Record<string, string | undefined>,
): ValidationResult<{
  from?: string
  to?: string
  userId?: string
  action?: string
  targetId?: string
  limit: number
  before?: string
  beforeId?: string
}> {
  const out: {
    from?: string
    to?: string
    userId?: string
    action?: string
    targetId?: string
    limit: number
    before?: string
    beforeId?: string
  } = { limit: ACCESS_AUDIT_QUERY_LIMITS.default }

  const parseIso = (value: string | undefined): { ok: true; iso?: string } | { ok: false } => {
    if (value == null || value === '') return { ok: true }
    if (Number.isNaN(Date.parse(value))) return { ok: false }
    return { ok: true, iso: new Date(value).toISOString() }
  }

  const from = parseIso(raw.from)
  if (!from.ok) return fail('from', 'validation.invalid_type')
  if (from.iso) out.from = from.iso
  const to = parseIso(raw.to)
  if (!to.ok) return fail('to', 'validation.invalid_type')
  if (to.iso) out.to = to.iso
  const before = parseIso(raw.before)
  if (!before.ok) return fail('before', 'validation.invalid_type')
  if (before.iso) out.before = before.iso

  if (raw.userId != null && raw.userId !== '') {
    if (!isUuidV4(raw.userId)) return fail('userId', 'validation.invalid_uuid_v4')
    out.userId = raw.userId
  }
  if (raw.targetId != null && raw.targetId !== '') {
    if (!isUuidV4(raw.targetId)) return fail('targetId', 'validation.invalid_uuid_v4')
    out.targetId = raw.targetId
  }
  if (raw.beforeId != null && raw.beforeId !== '') {
    if (!isUuidV4(raw.beforeId)) return fail('beforeId', 'validation.invalid_uuid_v4')
    out.beforeId = raw.beforeId
  }
  if (raw.action != null && raw.action !== '') {
    if (raw.action.length > 128) return fail('action', 'validation.invalid_type')
    out.action = raw.action
  }
  if (raw.limit != null && raw.limit !== '') {
    const n = Number(raw.limit)
    if (!Number.isInteger(n) || n < 1) return fail('limit', 'validation.invalid_integer')
    out.limit = Math.min(n, ACCESS_AUDIT_QUERY_LIMITS.max)
  }
  if (out.from && out.to && out.from > out.to) return fail('to', 'validation.invalid_type')
  return { ok: true, value: out }
}

/**
 * Validates the body of `PATCH /platform/sites/:siteId`. Only `active`/`suspended` are settable
 * through the API (`deleted` is a separate lifecycle). Replaces a hand-rolled parse in
 * `platform/routes.ts`; the route maps a rejection to its `site.invalid_status` problem.
 */
export function validateSiteStatusUpdate(
  input: unknown,
): ValidationResult<{ status: 'active' | 'suspended' }> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (input.status !== 'active' && input.status !== 'suspended') {
    return fail('status', 'validation.unknown_value')
  }
  return { ok: true, value: { status: input.status } }
}

/** Validates an enrollment request (declaration of a new site/device). */
export function validateEnrollRequest(input: unknown): ValidationResult<EnrollRequest> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!isNonEmptyString(input.siteId)) return fail('siteId', 'validation.required')
  if (!isNonBlankString(input.siteName)) return fail('siteName', 'validation.required')
  if (!isNonEmptyString(input.codePrefix)) return fail('codePrefix', 'validation.required')
  if (!isUuidV4(input.deviceId)) return fail('deviceId', 'validation.invalid_uuid_v4')
  if (input.deviceLabel !== undefined) {
    if (typeof input.deviceLabel !== 'string') return fail('deviceLabel', 'validation.invalid_type')
    // A device label is a short human name ("Poste réception RDC"). Unbounded, it would be a free
    // channel to write megabytes into `devices.device_label` on an unauthenticated route; the
    // app-level body limit caps the request, this caps the field.
    if (input.deviceLabel.length > MAX_DEVICE_LABEL_LENGTH) {
      return fail('deviceLabel', 'validation.max_length')
    }
  }
  return { ok: true, value: input as unknown as EnrollRequest }
}

/** Validates an entity type path parameter against the known taxonomy. */
export function validateEntityKind(input: unknown): ValidationResult<EntityKind> {
  if (!isDeclaredIn(ENTITY_KIND_SET, input)) {
    return fail('entityType', 'validation.unknown_value')
  }
  return { ok: true, value: input as EntityKind }
}

/** Validates optional pull pagination limit. */
export function validatePullLimit(input: unknown): ValidationResult<number | undefined> {
  if (input === undefined || input === null || input === '') {
    return { ok: true, value: undefined }
  }
  const n = typeof input === 'string' ? Number.parseInt(input, 10) : input
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    return fail('limit', 'validation.invalid_integer')
  }
  if (n > SYNC_LIMITS.maxPullLimit) {
    return fail('limit', 'validation.max_value')
  }
  return { ok: true, value: n }
}

/** Validates optional incremental pull `sinceHlc` parameter. */
export function validateSinceHlc(input: unknown): ValidationResult<string | undefined> {
  if (input === undefined || input === null || input === '') {
    return { ok: true, value: undefined }
  }
  if (!isWellFormedHlc(input)) {
    return fail('sinceHlc', 'validation.invalid_format')
  }
  return { ok: true, value: input }
}

/** Validates the optional `sinceSeq` pull cursor: a change number of the facility, 0 for all. */
export function validateSinceSeq(input: unknown): ValidationResult<number | undefined> {
  if (input === undefined || input === null || input === '') {
    return { ok: true, value: undefined }
  }
  if (typeof input !== 'string' || !/^\d{1,15}$/.test(input)) {
    return fail('sinceSeq', 'validation.invalid_integer')
  }
  return { ok: true, value: Number(input) }
}

/**
 * The warehouse feed's cursor (`since`): the facility's number of the last change served
 * (`change_seq`, ADR 0006 and 0008), in decimal digits. Absent means 0, the start of the stream.
 *
 * A cursor of the clock-ordered feed it replaced, `<hlc>` or `<hlc>|<uuid v4>`, is still accepted
 * and also means 0: that order could skip a change sent late, so a warehouse loaded by it gets one
 * full pass again, and from then on a number.
 *
 * Anything else is REFUSED, never read as 0: the two silent alternatives are re-reading the whole
 * site on every run, or resuming from a position the consumer never asked for.
 */
export function validateDataFeedCursor(input: unknown): ValidationResult<number> {
  if (input === undefined || input === null || input === '') return { ok: true, value: 0 }
  if (typeof input !== 'string') return fail('since', 'validation.invalid_format')
  if (/^\d{1,15}$/.test(input)) return { ok: true, value: Number(input) }
  // EXACTLY one separator, or none: neither a UUID nor the HLC's node (`HLC_NODE_PATTERN`) can
  // hold a `|`, so a cursor of the clock order had one at most.
  const [hlc, id, ...rest] = input.split('|')
  if (rest.length > 0 || !isWellFormedHlc(hlc)) return fail('since', 'validation.invalid_format')
  if (id !== undefined && !isUuidV4(id)) return fail('since', 'validation.invalid_uuid_v4')
  return { ok: true, value: 0 }
}

const CODE_PREFIX = /^[A-Za-z]{2,5}$/

/** Map offline password-policy issues to field codes — never echo the password value. */
function bootstrapPasswordCode(issue: AccountPasswordIssue): ValidationErrorCode {
  if (issue === 'too-short') return 'validation.min_length'
  if (issue === 'too-long') return 'validation.max_length'
  return 'validation.invalid_format'
}

function validateBootstrapAdmin(input: unknown): ValidationResult<BootstrapAdminInput> {
  if (!isPlainObject(input)) return fail('bootstrapAdmin', 'validation.invalid_type')
  if (!isNonBlankString(input.name)) return fail('bootstrapAdmin.name', 'validation.required')
  if (!isNonBlankString(input.username)) return fail('bootstrapAdmin.username', 'validation.required')
  if (!isNonEmptyString(input.password)) return fail('bootstrapAdmin.password', 'validation.required')
  // Full account policy (length, letter, digit, blocklist, breached patterns) — same bar as the
  // browser / ecosystem register. Length alone used to let `aaaaaaaaaaaa` through create-site.
  const passwordIssue = accountPasswordIssue(input.password)
  if (passwordIssue !== null) {
    return fail('bootstrapAdmin.password', bootstrapPasswordCode(passwordIssue))
  }
  if (input.role !== undefined && input.role !== FIRST_ACCOUNT_ROLE) {
    return fail('bootstrapAdmin.role', 'validation.unknown_value')
  }
  return { ok: true, value: input as unknown as BootstrapAdminInput }
}

export function validatePlatformLoginRequest(input: unknown): ValidationResult<PlatformLoginRequest> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!isNonEmptyString(input.username)) return fail('username', 'validation.required')
  if (!isNonEmptyString(input.password)) return fail('password', 'validation.required')
  return { ok: true, value: input as unknown as PlatformLoginRequest }
}

export function validateCreateSiteRequest(input: unknown): ValidationResult<CreateSiteRequest> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!isNonBlankString(input.name)) return fail('name', 'validation.required')
  if (!isNonEmptyString(input.codePrefix) || !CODE_PREFIX.test(input.codePrefix)) {
    return fail('codePrefix', 'validation.invalid_format')
  }
  const admin = validateBootstrapAdmin(input.bootstrapAdmin)
  if (!admin.ok) return admin
  if (!isTimeZone(input.timeZone)) return fail('timeZone', 'validation.invalid_format')
  if (input.currency !== undefined && !isCurrency(input.currency)) {
    return fail('currency', 'validation.unknown_value')
  }
  // Absent: the service writes the consultation practice. Present: the set the operator ticked.
  let moduleFlags: CreateSiteRequest['moduleFlags']
  if (input.moduleFlags !== undefined) {
    const flags = parseSellableModuleOverrides(input.moduleFlags)
    if (!flags.ok) return fail(flags.field, 'validation.unknown_value')
    moduleFlags = flags.value
  }
  if (input.leadId !== undefined && !isUuidV4(input.leadId)) {
    return fail('leadId', 'validation.invalid_uuid_v4')
  }
  let subscription: CreateSiteRequest['subscription']
  if (input.subscription !== undefined) {
    const sub = validateSiteSubscription(input.subscription)
    if (!sub.ok) return sub
    subscription = sub.value
  }
  let smsCredit: number | undefined
  if (input.smsCredit !== undefined && input.smsCredit !== null) {
    if (
      typeof input.smsCredit !== 'number' ||
      !Number.isInteger(input.smsCredit) ||
      input.smsCredit < 0 ||
      input.smsCredit > CREATE_SITE_SMS_CREDIT_MAX
    ) {
      return fail('smsCredit', 'validation.invalid_format')
    }
    if (input.smsCredit > 0) smsCredit = input.smsCredit
  }
  return {
    ok: true,
    value: {
      name: input.name.trim(),
      codePrefix: input.codePrefix.trim().toUpperCase(),
      bootstrapAdmin: admin.value,
      timeZone: input.timeZone,
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(moduleFlags !== undefined ? { moduleFlags } : {}),
      ...(input.leadId !== undefined ? { leadId: input.leadId } : {}),
      ...(subscription !== undefined ? { subscription } : {}),
      ...(smsCredit !== undefined ? { smsCredit } : {}),
    },
  }
}

/** Platform console: replace sellable optional entitlements on an existing practice. */
export function validateUpdateSiteModulesRequest(
  input: unknown,
): ValidationResult<UpdateSiteModulesRequest> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!Object.hasOwn(input, 'moduleFlags')) return fail('moduleFlags', 'validation.required')
  const flags = parseSellableModuleOverrides(input.moduleFlags)
  if (!flags.ok) return fail(flags.field, 'validation.unknown_value')
  return { ok: true, value: { moduleFlags: flags.value } }
}

/**
 * Telemetry counters. Fail-closed against the closed vocabulary (telemetry.ts): the server does
 * not trust the workstation to only send declared values. `epoch`, `appVersion` and `engine`
 * cannot be enumerated, so each is pinned to a narrow format instead.
 */
function validateTelemetryCounter(input: unknown, path: string): ValidationResult<TelemetryCounterWire> {
  if (!isPlainObject(input)) return fail(path, 'validation.invalid_type')

  if (!isUuidV4(input.epoch)) return fail(`${path}.epoch`, 'validation.invalid_uuid_v4')
  if (!isNonEmptyString(input.day) || !TELEMETRY_DAY_PATTERN.test(input.day)) {
    return fail(`${path}.day`, 'validation.invalid_format')
  }
  if (!isTelemetryCode(input.code)) return fail(`${path}.code`, 'validation.unknown_value')

  if (input.module !== TELEMETRY_NONE && !isModuleId(input.module)) {
    return fail(`${path}.module`, 'validation.unknown_value')
  }
  if (input.role !== TELEMETRY_NONE && !isRole(input.role)) {
    return fail(`${path}.role`, 'validation.unknown_value')
  }
  if (input.errorName !== TELEMETRY_NONE && !isKnownErrorName(input.errorName)) {
    return fail(`${path}.errorName`, 'validation.unknown_value')
  }
  if (input.duration !== TELEMETRY_NONE && !isDurationBucket(input.duration)) {
    return fail(`${path}.duration`, 'validation.unknown_value')
  }
  if (input.navigation !== TELEMETRY_NONE && !isNavigationKind(input.navigation)) {
    return fail(`${path}.navigation`, 'validation.unknown_value')
  }
  // Optional: a workstation older than the dimension does not send it, and stores as `'-'`.
  if (input.rule !== undefined && input.rule !== TELEMETRY_NONE && !isTelemetrySafetyRule(input.rule)) {
    return fail(`${path}.rule`, 'validation.unknown_value')
  }

  if (!isNonEmptyString(input.appVersion) || !TELEMETRY_APP_VERSION_PATTERN.test(input.appVersion)) {
    return fail(`${path}.appVersion`, 'validation.invalid_format')
  }
  if (!isNonEmptyString(input.engine) || !TELEMETRY_ENGINE_PATTERN.test(input.engine)) {
    return fail(`${path}.engine`, 'validation.invalid_format')
  }

  if (!isNonNegativeInteger(input.count)) return fail(`${path}.count`, 'validation.invalid_integer')
  if (input.count > TELEMETRY_MAX_COUNT) return fail(`${path}.count`, 'validation.max_value')

  const counter = input as unknown as TelemetryCounterWire
  return { ok: true, value: { ...counter, rule: counter.rule ?? TELEMETRY_NONE } }
}

export function validateTelemetryPushRequest(input: unknown): ValidationResult<TelemetryPushRequest> {
  if (!isPlainObject(input)) return fail('body', 'validation.invalid_type')
  if (!Array.isArray(input.counters)) return fail('counters', 'validation.invalid_type')
  if (input.counters.length > TELEMETRY_PUSH_MAX_COUNTERS) {
    return fail('counters', 'validation.max_items')
  }
  const counters: TelemetryCounterWire[] = []
  for (let i = 0; i < input.counters.length; i++) {
    const one = validateTelemetryCounter(input.counters[i], `counters[${i}]`)
    if (!one.ok) return one
    counters.push(one.value)
  }
  return { ok: true, value: { counters } }
}
