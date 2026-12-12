/** Facility (establishment) auth — login, join, security settings. */

import type { PasswordHash } from './password.js'
import type { Role } from './rbac.js'
import type { ModuleId } from './modules.js'
import { isModuleId } from './modules.js'
import { isCallingCode, parseBookingPolicy, type BookingPolicy } from './bookingPolicy.js'
import { isCoherentLocation, isLatitude, isLongitude } from './geo.js'
import { isCurrency } from './money.js'
import { isTimeZone } from './wallClock.js'
import { parseSmsSettings, type SmsSettings } from './sms.js'

/**
 * Post-provisioning site configuration that converges across a facility's workstations over the
 * facility HTTP flow. These are the fields that had NO server home and therefore
 * never left the workstation that set them; `name`/`codePrefix`/`security` are NOT here
 * because they already live on the `sites` row as their own columns and converge already.
 *
 * The server stores and serves this blob verbatim — it makes no decision on any field — so the wire
 * shape is deliberately loose: `enabledProgrammes` is a program-id list the client validates against
 * its own `ProgramId` union (which the contract does not know), and every field is optional so an
 * absent one means "the server has no opinion" and the client keeps its local value.
 */
export interface SiteConfig {
  /** ANC schedule preset. */
  cpnSchedule?: 'FANC4' | 'WHO8'
  /** Gestation length in days: 280 (WHO 40 weeks) or 287 (FR 41 weeks). */
  termDays?: 280 | 287
  /** Clinical programme ids enabled on this site (validated client-side against `ProgramId`). */
  enabledProgrammes?: string[]
  /**
   * Optional-module entitlements.
   * READ from login / site info (platform entitlements). Facility `PATCH /site-config`
   * refuses this field — only the platform console may entitle modules.
   * Absent `moduleEntitlements` means the consultation practice, plus these flags.
   */
  moduleFlags?: Partial<Record<ModuleId, boolean>>
  /** `'explicit'` = only the true flags count. Absent = the consultation practice. */
  moduleEntitlements?: 'explicit'
  /** Printed-document header — facility contact block. */
  address?: string
  city?: string
  phone?: string
  /**
   * WGS84 decimal degrees for the public directory map. Always a pair — a lone value is
   * dropped on read and refused on write, like the agenda window.
   */
  latitude?: number
  longitude?: number
  /** Facility default UI locale for workstations that have never chosen one. */
  defaultLocale?: 'fr' | 'en'
  /**
   * DHIS2 SNIS-export mapping — the deployment-specific identifiers the SNIS `dataValueSet`
   * export needs, with no other home (no existing line supplies this documented "deployment
   * config"). `orgUnit` / `dataSet` are DHIS2 UIDs; `elementMap` maps this app's internal indicator
   * keys (`cpn_total`, `dx_<icd10>`…) to DHIS2 dataElement UIDs. All optional: an unset mapping keeps
   * the existing behaviour (the internal key travels as `dataElement`, flagged `-unmapped`), so the
   * export is never blocked — it merely stops being un-configurable.
   */
  dhis2Mapping?: Dhis2Mapping
  /**
   * Visible agenda window: whole hours, `0 ≤ agendaStartHour < agendaEndHour ≤ 24`. The
   * write boundary enforces the PAIR — a patch naming one must name both — so a stored config
   * never carries a lone or inverted window. Absent pair = product default (07–20 in the web app).
   */
  agendaStartHour?: number
  agendaEndHour?: number
  /**
   * The facility's IANA time zone (`Africa/Bamako`). Appointments stay zone-less wall clocks; the
   * server reads this to know what "now" is on the facility's wall, when a cancellation cutoff
   * passes and when a reminder leaves (`wallClock.ts`). Absent, online booking refuses
   * `booking.not_configured` rather than guess.
   */
  timeZone?: string
  /** Calling code of the facility's country (`+223`): a local phone number gets it prefixed. */
  callingCode?: string
  /**
   * What the country calls its national identity number ("NNI"), up to
   * {@link NATIONAL_ID_NAME_MAX} characters. Absent or empty: the NINA, with its own shape.
   */
  nationalIdName?: string
  /**
   * The currency the facility counts in (ISO 4217). Every amount it stores is a whole number of that
   * currency's smallest unit, whatever the field is called (`priceXof`). Absent: XOF. The operator
   * sets it when the facility is created; nothing changes it afterwards, because the prices and
   * invoices already written would change value with it.
   */
  currency?: string
  /** How the facility opens itself to patients (`bookingPolicy.ts`). Absent: the defaults. */
  booking?: BookingPolicy
  /** Its confirmation and reminder texts, and whether it sends them (`sms.ts`). Absent: none sent. */
  sms?: SmsSettings
}

/** It stands in a list and on a printed card, beside the number. */
export const NATIONAL_ID_NAME_MAX = 30

/** A name as it is printed, or `''` for none. No control character: it reaches paper and FHIR. */
export function isNationalIdName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= NATIONAL_ID_NAME_MAX &&
    value === value.trim() &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  )
}

/** Deployment-specific DHIS2 identifiers for the SNIS export. */
export interface Dhis2Mapping {
  orgUnit?: string
  dataSet?: string
  elementMap?: Record<string, string>
}

/**
 * Patch to `PATCH /facility/site-config`: contact, programmes, agenda window, locale, …
 * `moduleFlags` and `moduleEntitlements` are omitted: only the platform entitlements door writes those.
 * So is `currency`: it is set when the facility is created, for good.
 * `latitude` / `longitude` may be `null` to clear a published point (pair required).
 */
export type FacilitySiteConfigPatch = Omit<
  Partial<Omit<SiteConfig, 'moduleFlags' | 'moduleEntitlements' | 'currency'>>,
  'latitude' | 'longitude'
> & {
  latitude?: number | null
  longitude?: number | null
}

export interface SiteSecuritySettings {
  recoveryKeyEnabled: boolean
  mfaNewDeviceEnabled: boolean
  /**
   * The second factor is owed by EVERY professional account of the facility, in every role, and no
   * personal `off` exemption applies (privacy programme). Implies `mfaNewDeviceEnabled`.
   * Rows written before this field existed read as `false` — what they always meant.
   */
  mfaMandatory: boolean
  /**
   * Days without a sign-in after which the account is refused (`auth.account_inactive`) until an
   * account manager reopens it. `0` = off. Absent on a legacy row parses as `0` so existing
   * facilities are not cut by a deploy; new sites inherit {@link DEFAULT_SITE_SECURITY}.
   */
  inactiveAccountDays: number
}

/** Inclusive bounds for `inactiveAccountDays` (0 = policy off). */
export const INACTIVE_ACCOUNT_DAYS_MAX = 3650

/**
 * Explicit baseline written when a site is created (DB column default + platform INSERT).
 * NEVER use this as a silent parse fallback for corrupt JSON — that would fail-open:
 * missing MFA config would look like "MFA off on purpose".
 */
export const DEFAULT_SITE_SECURITY: SiteSecuritySettings = {
  // ON by default: a health site's password reset needs ANOTHER admin, and a platform operator cannot
  // reset a facility user. So a SOLE admin who forgets their password, on a site provisioned with
  // recovery off, loses the site's data irrecoverably. The recovery key is the escape hatch; a
  // safety net that costs the admin one secret to store is the right default for patient data.
  recoveryKeyEnabled: true,
  // MFA is ON for every new facility: professionals owe a second factor. Existing rows without
  // `mfaMandatory` still parse as off — only NEW sites inherit this (column default after
  // `005_site_security_defaults.sql`; go-live turns older rows on by hand).
  mfaNewDeviceEnabled: true,
  mfaMandatory: true,
  // A colleague who left and was never given an `accessEndsOn` is cut after three months without
  // a sign-in. Legacy rows without the field stay at 0 (off) until an administrator turns it on.
  inactiveAccountDays: 90,
}

export class InvalidSiteSecurityError extends Error {
  constructor(message = 'security_settings missing or corrupt') {
    super(message)
    this.name = 'InvalidSiteSecurityError'
  }
}

/**
 * Fail-closed parse: `recoveryKeyEnabled` and `mfaNewDeviceEnabled` must be real booleans.
 * `mfaMandatory` may be ABSENT (a row older than the field = off), but a present non-boolean is
 * corrupt and refuses — an unreadable mandate must never read as "no mandate".
 * `inactiveAccountDays` may be ABSENT (legacy = off); a present non-integer or out-of-range value
 * is corrupt.
 */
export function parseSiteSecuritySettings(raw: unknown): SiteSecuritySettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidSiteSecurityError()
  }
  const o = raw as Record<string, unknown>
  if (typeof o.recoveryKeyEnabled !== 'boolean' || typeof o.mfaNewDeviceEnabled !== 'boolean') {
    throw new InvalidSiteSecurityError(
      'security_settings must include boolean recoveryKeyEnabled and mfaNewDeviceEnabled',
    )
  }
  if (o.mfaMandatory !== undefined && typeof o.mfaMandatory !== 'boolean') {
    throw new InvalidSiteSecurityError('security_settings.mfaMandatory must be a boolean')
  }
  let inactiveAccountDays = 0
  if (o.inactiveAccountDays !== undefined) {
    if (
      typeof o.inactiveAccountDays !== 'number' ||
      !Number.isInteger(o.inactiveAccountDays) ||
      o.inactiveAccountDays < 0 ||
      o.inactiveAccountDays > INACTIVE_ACCOUNT_DAYS_MAX
    ) {
      throw new InvalidSiteSecurityError(
        'security_settings.inactiveAccountDays must be an integer 0..3650',
      )
    }
    inactiveAccountDays = o.inactiveAccountDays
  }
  const mfaMandatory = o.mfaMandatory === true
  return {
    recoveryKeyEnabled: o.recoveryKeyEnabled,
    // A mandate cannot exist without the facility-wide check being on.
    mfaNewDeviceEnabled: o.mfaNewDeviceEnabled || mfaMandatory,
    mfaMandatory,
    inactiveAccountDays,
  }
}

export interface FacilitySiteInfo {
  siteId: string
  name: string
  codePrefix: string
  /** Operator has checked the facility's documents. Gates public booking. */
  verified: boolean
  security: SiteSecuritySettings
  /**
   * Post-provisioning configuration. Always present on the wire — an empty object
   * on a site that has never saved config — so the client can merge it unconditionally.
   */
  config: SiteConfig
}

/** True when every element is a non-empty string (a programme-id list). */
function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0)
}

/**
 * Validate a `Dhis2Mapping`: an object whose optional `orgUnit`/`dataSet` are strings and whose
 * optional `elementMap` is a flat string→string record. Rejects any other shape — the whole patch is
 * refused rather than storing a half-typed mapping the SNIS export would silently mis-use.
 */
function checkDhis2Mapping(value: unknown): { ok: true; value: unknown } | { ok: false } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false }
  const o = value as Record<string, unknown>
  for (const key of Object.keys(o)) {
    if (key !== 'orgUnit' && key !== 'dataSet' && key !== 'elementMap') return { ok: false }
  }
  if (o.orgUnit !== undefined && typeof o.orgUnit !== 'string') return { ok: false }
  if (o.dataSet !== undefined && typeof o.dataSet !== 'string') return { ok: false }
  if (o.elementMap !== undefined) {
    if (!o.elementMap || typeof o.elementMap !== 'object' || Array.isArray(o.elementMap)) {
      return { ok: false }
    }
    for (const v of Object.values(o.elementMap as Record<string, unknown>)) {
      if (typeof v !== 'string') return { ok: false }
    }
  }
  return { ok: true, value }
}

/**
 * Validate ONE `SiteConfig` field: returns the value if the key is known AND the value is
 * well-typed, or a `{ field }` rejection. Shared by the strict write boundary and the lenient read.
 * `undefined` is never a valid stored value — a field is present or absent, never explicitly unset.
 */
function checkSiteConfigField(
  key: string,
  value: unknown,
): { ok: true; value: unknown } | { ok: false } {
  switch (key) {
    case 'cpnSchedule':
      return value === 'FANC4' || value === 'WHO8' ? { ok: true, value } : { ok: false }
    case 'termDays':
      return value === 280 || value === 287 ? { ok: true, value } : { ok: false }
    case 'defaultLocale':
      return value === 'fr' || value === 'en' ? { ok: true, value } : { ok: false }
    case 'address':
    case 'city':
    case 'phone':
      return typeof value === 'string' ? { ok: true, value } : { ok: false }
    case 'latitude':
      return isLatitude(value) ? { ok: true, value } : { ok: false }
    case 'longitude':
      return isLongitude(value) ? { ok: true, value } : { ok: false }
    case 'enabledProgrammes':
      return isStringArray(value) ? { ok: true, value } : { ok: false }
    case 'moduleFlags':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false }
      for (const [id, on] of Object.entries(value as Record<string, unknown>)) {
        if (!isModuleId(id) || typeof on !== 'boolean') return { ok: false }
      }
      return { ok: true, value }
    case 'moduleEntitlements':
      return value === 'explicit' ? { ok: true, value } : { ok: false }
    case 'dhis2Mapping':
      return checkDhis2Mapping(value)
    case 'agendaStartHour':
    case 'agendaEndHour':
      return isGridHour(value) ? { ok: true, value } : { ok: false }
    case 'timeZone':
      return isTimeZone(value) ? { ok: true, value } : { ok: false }
    case 'currency':
      return isCurrency(value) ? { ok: true, value } : { ok: false }
    case 'nationalIdName':
      return isNationalIdName(value) ? { ok: true, value } : { ok: false }
    case 'callingCode':
      return isCallingCode(value) ? { ok: true, value } : { ok: false }
    case 'booking': {
      const policy = parseBookingPolicy(value)
      return policy ? { ok: true, value: policy } : { ok: false }
    }
    case 'sms': {
      const settings = parseSmsSettings(value)
      return settings ? { ok: true, value: settings } : { ok: false }
    }
    default:
      return { ok: false }
  }
}

/** The agenda grid a facility that never set its own window draws: a working day. */
export const AGENDA_DEFAULT_START_HOUR = 8
export const AGENDA_DEFAULT_END_HOUR = 18

/** A whole hour an agenda grid can start or end on: integer 0–24. `24` is a valid END (a
 * window is `[start, end)`, so 24 means "rows through 23–24", i.e. midnight); a START of 24 is
 * impossible because the pair rule in {@link validateSiteConfigPatch} requires `start < end`. */
export function isGridHour(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 24
}

/**
 * LENIENT read of a stored `config` JSONB column: whitelists known, well-typed fields and silently
 * drops anything else. Defense-in-depth — the value was validated on write ({@link validateSiteConfigPatch}),
 * so a bad field here means the column was tampered with out of band; dropping it keeps a workstation
 * bootable rather than letting one stray key brick every login. Non-object input → `{}`.
 */
export function parseSiteConfig(raw: unknown): SiteConfig {
  const out: SiteConfig = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const sink = out as Record<string, unknown>
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const checked = checkSiteConfigField(key, value)
    if (checked.ok) sink[key] = checked.value
  }
  // Same defense-in-depth for the agenda-window PAIR: a lone or inverted window can only
  // come from out-of-band tampering (the write boundary refuses it), and serving it would draw a
  // zero- or negative-height grid. Dropping both falls back to the product default.
  if (!isCoherentAgendaWindow(out.agendaStartHour, out.agendaEndHour)) {
    delete out.agendaStartHour
    delete out.agendaEndHour
  }
  // Same pair rule for the map point: a lone coordinate is not a place.
  if (!isCoherentLocation(out.latitude, out.longitude)) {
    delete out.latitude
    delete out.longitude
  }
  return out
}

/** Both absent, or both present with `start < end`. */
export function isCoherentAgendaWindow(start: number | undefined, end: number | undefined): boolean {
  if (start === undefined && end === undefined) return true
  return start !== undefined && end !== undefined && start < end
}

/**
 * STRICT validation of a `PATCH /facility/site-config` body — the fail-closed write boundary.
 * The body must be an object; every PRESENT field must be a known {@link SiteConfig}
 * key with a well-typed value, or the whole patch is rejected naming the offending field.
 * `moduleFlags` is refused: entitlements are operator-only — hiding Settings is not a control.
 * An empty patch is valid (a no-op).
 */
export function validateSiteConfigPatch(
  raw: unknown,
): { ok: true; patch: FacilitySiteConfigPatch } | { ok: false; field: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'body' }
  const patch: FacilitySiteConfigPatch = {}
  const sink = patch as Record<string, unknown>
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    // Refuse before the field checker: moduleFlags is valid on READ (SiteConfig) but not on this write door.
    if (key === 'moduleFlags') return { ok: false, field: 'moduleFlags' }
    if (key === 'moduleEntitlements') return { ok: false, field: 'moduleEntitlements' }
    if (key === 'currency') return { ok: false, field: 'currency' }
    // `null` clears a published map point; the merge deletes the keys.
    if ((key === 'latitude' || key === 'longitude') && value === null) {
      sink[key] = null
      continue
    }
    const checked = checkSiteConfigField(key, value)
    if (!checked.ok) return { ok: false, field: key }
    sink[key] = checked.value
  }
  // Agenda-window PAIR rule: a patch naming either hour must name both, with start < end.
  // Field-by-field checks cannot see this, and accepting a lone hour would let the stored config
  // combine it with an older counterpart into a window nobody asked for.
  if (patch.agendaStartHour !== undefined || patch.agendaEndHour !== undefined) {
    if (!isCoherentAgendaWindow(patch.agendaStartHour, patch.agendaEndHour)) {
      return { ok: false, field: 'agendaStartHour' }
    }
  }
  // Map-point PAIR rule: set both, clear both, or touch neither.
  if (patch.latitude !== undefined || patch.longitude !== undefined) {
    const clearing = patch.latitude === null && patch.longitude === null
    const setting = isCoherentLocation(patch.latitude, patch.longitude)
    if (!clearing && !setting) return { ok: false, field: 'latitude' }
  }
  return { ok: true, patch }
}

export interface FacilityJoinResponse {
  site: FacilitySiteInfo
  serverTime: string
}

export interface FacilityLoginRequest {
  /** Optional when the username already names one facility. */
  siteId?: string
  username: string
  password: string
  deviceId: string
  deviceLabel?: string
  /** Optional. Still identifies a site for join/legacy callers; not required to enrol. */
  installationKey?: string
  /**
   * The "remember this workstation" secret a previous second factor earned on THIS workstation
   * for THIS person. Its hash must match the server's row for (site, device, user);
   * a device id alone is not a secret and never skips the challenge.
   */
  mfaTrustToken?: string
}

export interface FacilityUserInfo {
  userId: string
  name: string
  username: string
  role: string
}

export interface FacilityLoginResponse {
  user: FacilityUserInfo
  site: FacilitySiteInfo
  deviceToken: string
  /**
   * Short-lived person proof (HS256 JWT) for mutating sync.
   * Role is NOT taken from this token; the server resolves it live from facility_users.
   */
  personSession: string
  /** ISO timestamp when `personSession` expires (~20 min from mint). */
  personSessionExpiresAt: string
  deviceEnrolled: boolean
  /**
   * This workstation's number at the facility: its receipts form the series `P<number>`.
   * Handed out at the workstation's first sign-in and never reused, not even after a revocation.
   */
  stationNo: number
  /**
   * Present only when THIS response followed a successful second factor: the
   * workstation keeps it and sends it back as `mfaTrustToken`. Shown once; the server keeps a hash.
   */
  mfaTrustToken?: string
  serverTime: string
}

/** Refresh the person session without rotating the device bearer (device auth required). */
export interface FacilitySessionRequest {
  username: string
  password: string
}

export interface FacilitySessionResponse {
  user: FacilityUserInfo
  personSession: string
  personSessionExpiresAt: string
  serverTime: string
}

/**
 * `POST /facility/session/renew`: a fresh person JWT for the SAME password proof. The
 * expiry never passes the ceiling counted from that proof; past it the server answers
 * `auth.reauthentication_required` and only `POST /facility/session` (the password) continues.
 */
export interface FacilitySessionRenewResponse {
  personSession: string
  personSessionExpiresAt: string
  serverTime: string
}

export interface FacilityUpsertUserRequest {
  userId: string
  username: string
  name: string
  /**
   * One of the known roles — validated server-side with `isRole` before the upsert. The COLUMN
   * stays free text (legacy rows may predate a role rename), so reads (`FacilityUserInfo.role`)
   * keep the wide `string` type and every consumer stays fail-closed on an unknown value.
   */
  role: Role
  /** Hashed in the browser, verified by the server — same code both sides (`./password.ts`). */
  passwordHash: PasswordHash
}

export interface RegenerateInstallationKeyResponse {
  installationKey: string
  serverTime: string
}

/** How the server matched a pushed access-log entry's claimed author to the token holder. */
export type AccessAttestation = 'attested' | 'unbound' | 'mismatch'

export interface AccessAuditEntry {
  id: string
  /** The author the WORKSTATION declared (never the token identity — that is what `attested` compares to). */
  userId: string
  /**
   * The person the SERVER recognised, when it recognised one. On a `mismatch` this is who was signed
   * in, and `userId` only whom the workstation declared. Absent from a server older than this field.
   */
  authoritativeUserId?: string | null
  attested: AccessAttestation
  action: string
  targetType: string | null
  /** Entity / dossier id when the event names one. */
  targetId: string | null
  emergency: boolean
  /** ISO timestamp of the access (UTC). */
  at: string
  /** `'user'` or `'system'` (automated server path). */
  actorKind: 'user' | 'system'
  /** Person-session correlation (`<userId>:<auth_time>`); never a token. */
  sessionId: string | null
  /** Sync changeId or journal-request UUID. */
  requestId: string | null
  /** Field NAMES touched by a write — values are never returned here. */
  changedFields: string[] | null
}

/** Filters for the facility admin central-journal read / CSV export. */
export interface FacilityAccessAuditQuery {
  /** Inclusive lower bound on `at` (ISO-8601). */
  from?: string
  /** Inclusive upper bound on `at` (ISO-8601). */
  to?: string
  /** Declared author (`user_id`). */
  userId?: string
  /** Exact action code (e.g. `view-record`, `entity.update`). */
  action?: string
  /** Dossier / entity id (`target_id`). */
  targetId?: string
  /** Page size (capped server-side). */
  limit?: number
  /** Keyset cursor: ISO `at` of the last row of the previous page. Skips the rows that share it. */
  before?: string
  /** Keyset cursor: `id` of the last row of the previous page. Skips none. */
  beforeId?: string
}

/**
 * Admin view of the CENTRAL access journal. The server labels every pushed
 * read `attested`/`unbound`/`mismatch`; this surfaces the counts and filtered entries so an admin
 * can tell whether a shared workstation is attributing reads to the wrong caregiver, and can search
 * by period / user / action / dossier. Reason text (encrypted PHI) is deliberately NOT returned.
 */
export interface FacilityAccessAuditResponse {
  counts: { attested: number; unbound: number; mismatch: number }
  recent: AccessAuditEntry[]
  serverTime: string
  /** True when more rows exist after the last of `recent`: ask for them with its id as `beforeId`. */
  hasMore: boolean
}

export interface FacilitySecurityPatch {
  recoveryKeyEnabled?: boolean
  mfaNewDeviceEnabled?: boolean
  mfaMandatory?: boolean
  inactiveAccountDays?: number
}

/**
 * Strictly validate a `PATCH /facility/security` body, mirroring {@link validateSiteConfigPatch}.
 *
 * WHY: an unvalidated body lets a non-boolean value (e.g. `"yes"`) flow through
 * `updateSiteSecurity`'s nullish-coalescing merge into `sites.security_settings` verbatim.
 * `parseSiteSecuritySettings` then throws on every later read, and `facilityLogin` →
 * `siteInfoOrCorrupt` returns `site.security_corrupt` for the WHOLE site — with no self-heal (a
 * corrective PATCH re-parses the corrupt row first and refuses). A malformed request could
 * therefore brick every login. Accept ONLY the known keys with the right types, so the route can
 * answer 422 instead of persisting it.
 */
export function validateSiteSecurityPatch(
  raw: unknown,
): { ok: true; patch: FacilitySecurityPatch } | { ok: false; field: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'body' }
  const patch: FacilitySecurityPatch = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === 'recoveryKeyEnabled' || key === 'mfaNewDeviceEnabled' || key === 'mfaMandatory') {
      if (typeof value !== 'boolean') return { ok: false, field: key }
      patch[key] = value
      continue
    }
    if (key === 'inactiveAccountDays') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > INACTIVE_ACCOUNT_DAYS_MAX
      ) {
        return { ok: false, field: key }
      }
      patch.inactiveAccountDays = value
      continue
    }
    return { ok: false, field: key }
  }
  return { ok: true, patch }
}

export interface FacilityDeviceSummary {
  deviceId: string
  label: string | null
  enrolledAt: string
  lastSyncAt: string | null
}

export interface FacilityDevicesResponse {
  devices: FacilityDeviceSummary[]
  serverTime: string
}
