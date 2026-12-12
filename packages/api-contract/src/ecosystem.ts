import type { ManagedStatus } from './patientActions.js'
import { MFA_CODE_MAX_LENGTH, MFA_TOKEN_MAX_LENGTH } from './mfa.js'
import type { ValidationErrorCode } from './problems.js'
import { isUuidV4, type ValidationResult } from './validation.js'

/**
 * Account and multi-establishment wire shapes. Clinical payloads are not here — the account
 * receives short projected facts only.
 */

/** Login token. Lower case, 3–64 characters, starts with a letter or digit. */
const ACCOUNT_LOGIN = /^[a-z0-9][a-z0-9._-]{2,63}$/

export function normalizeAccountLogin(raw: string): string | null {
  const login = raw.trim().toLowerCase()
  return ACCOUNT_LOGIN.test(login) ? login : null
}

/** Name shown on the account and on a grant. Not a clinical identifier. */
export function parseDisplayName(raw: string): string | null {
  const name = raw.trim().replace(/\s+/g, ' ')
  if (name.length < 1 || name.length > 80) return null
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return null
  }
  return name
}

export interface EcosystemPerson {
  id: string
  login: string
  displayName: string
}

export interface EcosystemMembership {
  siteId: string
  siteName: string
  role: string
}

export interface EcosystemRecordLink {
  siteId: string
  siteName: string
}

/** Max length of a clinician's free-text motive on an access request. */
export const CHART_ACCESS_REQUEST_REASON_MAX = 280

/** Body of `POST /facility/ecosystem/access-request`. */
export interface ChartAccessRequestCreate {
  patientId: string
  /** The clinician's motive; at most {@link CHART_ACCESS_REQUEST_REASON_MAX} characters once normalised. */
  reason?: string
}

/**
 * Motive as stored: trim + collapse whitespace. Over {@link CHART_ACCESS_REQUEST_REASON_MAX} is
 * refused, never truncated — the patient must see what the clinician wrote.
 */
export function parseChartAccessRequestReason(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; code: ValidationErrorCode } {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (typeof raw !== 'string') return { ok: false, code: 'validation.invalid_type' }
  const normalised = raw.trim().replace(/\s+/g, ' ')
  if (!normalised) return { ok: true, value: null }
  if (normalised.length > CHART_ACCESS_REQUEST_REASON_MAX) {
    return { ok: false, code: 'validation.max_length' }
  }
  return { ok: true, value: normalised }
}

/** `POST /facility/ecosystem/access-request`: a patient id, and an optional bounded motive. */
export function validateChartAccessRequestCreate(
  raw: unknown,
): ValidationResult<ChartAccessRequestCreate> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  const patientId = typeof raw.patientId === 'string' ? raw.patientId.trim() : ''
  if (!isUuidV4(patientId)) return fail('patientId', 'validation.invalid_uuid_v4')
  const reason = parseChartAccessRequestReason(raw.reason)
  if (!reason.ok) return fail('reason', reason.code)
  return { ok: true, value: { patientId, ...(reason.value ? { reason: reason.value } : {}) } }
}

/** Pending request: who asks and from which workplace (never among the places offered). */
export interface ChartAccessRequest {
  id: string
  requesterLogin: string
  requesterName: string
  workplaceSiteId: string
  workplaceSiteName: string
  requestedAt: string
  /** Clinician's motive when present; null/omitted when they sent none. */
  reason?: string | null
}

export type ChartAccessRequestStatus = 'pending' | 'approved' | 'declined'

/** The clinician's side of the same request: its state, nothing about the patient's other places. */
export interface ChartAccessRequestState {
  status: ChartAccessRequestStatus
  at: string
}

/** Establishments, linked records, and the requests waiting for this person's answer. */
export interface EcosystemAccount {
  person: EcosystemPerson
  memberships: EcosystemMembership[]
  records: EcosystemRecordLink[]
  accessRequests: ChartAccessRequest[]
  /**
   * Establishments that say this person works there, waiting for the holder's answer: none of them
   * opens anything before it. Absent from a server that does not ask.
   */
  invitations?: EcosystemMembership[]
}

/**
 * Enter a facility from the account: password again — enrols the workstation and seals its DB;
 * the account session alone must not do that.
 */
export interface EcosystemEntryRequest {
  siteId: string
  password: string
  deviceId: string
  deviceLabel?: string
  /** Same "remember this workstation" secret a facility login sends. */
  mfaTrustToken?: string
}

/**
 * How long a chart grant stays open. Presets are resolved server-side so a skewed
 * client clock cannot mint a far-future grant.
 */
export const CHART_GRANT_DURATIONS = ['until_revoked', '1d', '7d', '30d'] as const
export type ChartGrantDuration = (typeof CHART_GRANT_DURATIONS)[number]

export function isChartGrantDuration(value: unknown): value is ChartGrantDuration {
  return typeof value === 'string' && (CHART_GRANT_DURATIONS as readonly string[]).includes(value)
}

/** Which establishments the patient opens when approving a request. Empty means decline. */
export interface ChartAccessDecision {
  sourceSiteIds: string[]
  /** How long each grant stays live; omitted means `until_revoked`. Ignored on decline. */
  duration?: ChartGrantDuration
}

/** Login and registration add the session the browser keeps. */
export interface EcosystemHome extends EcosystemAccount {
  session: string
  expiresAt: string
}

export type ChartFactKind =
  | 'encounter'
  | 'condition'
  | 'prescription'
  /** A medicine taken outside the establishment's prescriptions. */
  | 'treatment'
  | 'procedure'
  | 'immunization'
  | 'allergy'

/** One prescribed medicine, in the prescriber's words. */
export interface ChartMedicine {
  label: string
  dosage: string
  route?: string
  frequency?: string
  durationDays?: number
  quantity?: number
  asNeeded?: boolean
  asNeededReason?: string
  instructions?: string
  dose?: { amount: number; unit: string; timesPerDay: number }
}

/** One recognizable act, with the establishment kept beside it by the parent record. */
export interface ChartFact {
  kind: ChartFactKind
  entityId: string
  at: string
  title: string
  detail: string
  /** Encounter this fact belongs to, when it has one. Used to hide a whole sensitive visit. */
  encounterId?: string
  /**
   * True when the visit is marked sensitive. The patient's own record still shows it.
   * A grant does not: a broad "open my other establishments" must not carry it across.
   */
  sensitive: boolean
  /**
   * Every medicine of a prescription, whole. `title` and `detail` say them in one text, for a
   * workstation that does not read this list.
   */
  medicines?: ChartMedicine[]
  /** An allergy says here whether it can be relied on: `unconfirmed`, or `free-text` from the form. */
  status?: string
}

export interface EstablishmentRecord {
  siteId: string
  siteName: string
  patientId: string
  facts: ChartFact[]
  /**
   * When this establishment appears on a clinician's shared-record view, the end of the
   * patient's grant that opened it. Absent on the patient's own chart.
   */
  grantExpiresAt?: string | null
}

export interface EcosystemGrant {
  id: string
  granteeLogin: string
  granteeName: string
  sourceSiteId: string
  sourceSiteName: string
  grantedAt: string
  /** ISO end time when set; omitted / null means until the patient revokes. */
  expiresAt: string | null
}

/**
 * One clinician opening of a granted establishment, visible on the patient's own chart.
 * Built from `ecosystem.shared_read` access-audit rows for this person's links.
 */
export interface EcosystemSharedRead {
  id: string
  at: string
  readerLogin: string
  readerName: string
  sourceSiteId: string
  sourceSiteName: string
}

export interface EcosystemChart {
  establishments: EstablishmentRecord[]
  grants: EcosystemGrant[]
  sharedReads: EcosystemSharedRead[]
}

/**
 * One appointment in the person's account: one they booked signed in, or one of a chart
 * an establishment linked to them. Never the chart itself: when, where, with whom, what for.
 */
export interface AccountAppointment {
  siteId: string
  siteName: string
  start: string
  end: string
  clinicianName: string
  motiveLabel?: string
  status: ManagedStatus
  /** Its manage link's token, when it was booked online: the account moves or cancels it there. */
  manageToken?: string
  /** Booked for a relative from the account: their given and family names. */
  forName?: string
}

/** `GET /ecosystem/appointments`: upcoming first, then the recent past. */
export interface AccountAppointmentsResponse {
  appointments: AccountAppointment[]
}

/** Account-door second-factor status (`GET /ecosystem/mfa`). */
export interface PersonMfaStatusResponse {
  enrolled: boolean
  serverTime: string
}

/**
 * Body of `POST /ecosystem/mfa/setup`. An enrolled account rotates only with a valid
 * `currentCode` from the authenticator it replaces: the account session alone must not do it.
 */
export interface PersonMfaSetupRequest {
  currentCode?: string
}

/** Candidate secret returned once by `POST /ecosystem/mfa/setup`. Active only once confirmed. */
export interface PersonMfaSetupResponse {
  totpSecret: string
  otpauthUrl: string
  /** The candidate is dropped if not confirmed by then. */
  expiresAt: string
  serverTime: string
}

/** Body of `POST /ecosystem/mfa/confirm` (a code from the candidate) and `/disable` (current). */
export interface PersonMfaCodeRequest {
  code: string
}

/** Answer of `POST /ecosystem/mfa/confirm` and `/disable`. */
export interface PersonMfaAckResponse {
  serverTime: string
}

/** Second step of a challenged account sign-in (`POST /ecosystem/mfa/complete`). */
export interface PersonMfaCompleteRequest {
  ticket: string
  code: string
}

function fail<T>(field: string, code: ValidationErrorCode): ValidationResult<T> {
  return { ok: false, errors: [{ field, code }] }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A TOTP code field: present, a string, and short — the six-digit check is the server's. */
function codeIssue(value: unknown): ValidationErrorCode | null {
  if (value === undefined || value === '') return 'validation.required'
  if (typeof value !== 'string') return 'validation.invalid_type'
  if (value.length > MFA_CODE_MAX_LENGTH) return 'validation.max_length'
  return null
}

/** `POST /ecosystem/mfa/setup`: the body is optional; `currentCode`, when sent, is a code. */
export function validatePersonMfaSetupRequest(raw: unknown): ValidationResult<PersonMfaSetupRequest> {
  if (raw === undefined || raw === null) return { ok: true, value: {} }
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  if (raw.currentCode === undefined) return { ok: true, value: {} }
  const issue = codeIssue(raw.currentCode)
  if (issue) return fail('currentCode', issue)
  return { ok: true, value: { currentCode: raw.currentCode as string } }
}

/** `POST /ecosystem/mfa/confirm` and `/disable`. */
export function validatePersonMfaCodeRequest(raw: unknown): ValidationResult<PersonMfaCodeRequest> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  const issue = codeIssue(raw.code)
  if (issue) return fail('code', issue)
  return { ok: true, value: { code: raw.code as string } }
}

/** `POST /ecosystem/mfa/complete`. */
export function validatePersonMfaCompleteRequest(
  raw: unknown,
): ValidationResult<PersonMfaCompleteRequest> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  if (raw.ticket === undefined || raw.ticket === '') return fail('ticket', 'validation.required')
  if (typeof raw.ticket !== 'string') return fail('ticket', 'validation.invalid_type')
  if (raw.ticket.length > MFA_TOKEN_MAX_LENGTH) return fail('ticket', 'validation.max_length')
  const issue = codeIssue(raw.code)
  if (issue) return fail('code', issue)
  return { ok: true, value: { ticket: raw.ticket, code: raw.code as string } }
}

/** `POST /facility/ecosystem/shared-record` — patient id in the body so paths never log it. */
export interface SharedRecordRequest {
  patientId: string
}

/**
 * What a clinician sees from other establishments while working in one.
 * `clinicianLinked` / `patientLinked` tell the screen why the list is empty
 * without inventing a chart.
 */
export interface SharedRecord {
  clinicianLinked: boolean
  patientLinked: boolean
  establishments: EstablishmentRecord[]
  /** This clinician's most recent request to this patient, if any. */
  request: ChartAccessRequestState | null
}
