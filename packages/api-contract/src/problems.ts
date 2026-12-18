/**
 * RFC 9457 Problem Details — the single source of truth for every error this API
 * can return.
 *
 * Why it lives in the contract package: the server RAISES these codes and the
 * web client TRANSLATES them. One table, imported by both, is what keeps the two
 * from drifting. Add a code here and the client's i18n bundle fails to compile
 * until it has a translation — see apps/web/src/i18n.
 *
 * The division of labour:
 *  - `code` is the stable, machine-readable contract. The client switches on it.
 *    It never changes once shipped; it is not prose and is never shown to a user.
 *  - `title` is a short DEVELOPER-facing summary, English, for logs and for
 *    someone reading a response by hand. It is deliberately NOT translated and
 *    NOT meant for display — RFC 9457 §3.1.4 says it should not vary between
 *    occurrences of the same type.
 *  - The user-facing sentence exists only in the client's i18n bundle, in the
 *    reader's language. That is the whole point: the backend ships no prose.
 */

import { NAMESPACE_ROOT } from './namespace.js'
import type { ReviewReason } from './types.js'

/** Namespace for `type` URIs. It does not resolve; RFC 9457 only requires a stable URI. */
const PROBLEM_TYPE_BASE = `${NAMESPACE_ROOT}/problems/`

interface ProblemDefinition {
  readonly status: number
  readonly title: string
}

/**
 * Every problem the API can return, with the HTTP status it maps to.
 *
 * A code maps to exactly ONE status — that is what makes centralised handling
 * possible: a call site names the problem, and the status follows from it rather
 * than being repeated (and eventually contradicted) at each `return`.
 */
export const PROBLEMS = {
  // ── Authentication and authorisation ──────────────────────────────────────
  'auth.missing_token': { status: 401, title: 'Authentication required' },
  'auth.invalid_token': { status: 401, title: 'Authentication failed' },
  /**
   * The person bound to this workstation, or proving themselves, was deactivated by the facility.
   * 403, not 401: the token is valid, and re-enrolling the workstation must not be offered as a
   * way round it.
   */
  'auth.user_deactivated': { status: 403, title: 'Account deactivated' },
  /**
   * The person's last day (`accessEndsOn`) has passed on the facility's wall clock. 403 for the
   * same reason as a deactivation; the administrator moves the date to give the access back.
   */
  'auth.user_access_ended': { status: 403, title: 'Account access ended' },
  /**
   * The person has not signed in for longer than the facility's idle-account delay. The account is
   * not deactivated: an account manager reopens it, and the same password works again (ADR 0004).
   */
  'auth.account_inactive': { status: 403, title: 'Account closed for inactivity' },
  /** An access review left an open account without a decision: it is recorded whole or not at all. */
  'review.incomplete': { status: 409, title: 'Access review incomplete' },
  /** An access review named an account this facility does not hold, or kept one already closed. */
  'review.unknown_account': { status: 422, title: 'Account not under review' },
  /** No emergency row of this facility's journal has that id (ADR 0009). */
  'emergency.not_found': { status: 404, title: 'Emergency access not found' },
  /** The emergency access already has its decision: it is recorded once and never changed. */
  'emergency.already_reviewed': { status: 409, title: 'Emergency access already reviewed' },
  /** The reviewer is the person who acted: someone else reviews an emergency access. */
  'emergency.self_review': { status: 403, title: 'Emergency access reviewed by its author' },
  /**
   * The facility revoked this workstation. 403, not 401: re-enrolling must not be tried — the
   * workstation erases what it holds instead.
   */
  'auth.device_revoked': { status: 403, title: 'Workstation revoked' },
  'auth.invalid_credentials': { status: 401, title: 'Authentication failed' },
  'auth.missing_admin_token': { status: 401, title: 'Admin authentication required' },
  'auth.invalid_admin_token': { status: 401, title: 'Admin authentication failed' },
  'auth.admin_forbidden': { status: 403, title: 'Admin access denied' },
  'auth.role_required': { status: 403, title: 'Insufficient role' },
  'auth.role_change_forbidden': { status: 403, title: 'Role change denied' },
  // Person session JWT — required alongside the device bearer on every
  // /sync and /facility route except the exemptions in apps/sync-api/src/auth/personSessionScope.ts.
  'auth.person_session_required': { status: 401, title: 'Person session required' },
  'auth.person_session_invalid': { status: 401, title: 'Person session invalid or expired' },
  'auth.person_device_mismatch': {
    status: 403,
    title: 'Person session does not match this device binding',
  },
  // The person session is still valid, but the password proof it descends from is older than the
  // renewal ceiling: renewal refuses, the password is needed again.
  'auth.reauthentication_required': { status: 401, title: 'Sign in again to continue' },
  /**
   * The person session is valid, but the password proof is older than the step-up window required
   * for a sensitive action (export, erasure fulfill, MFA disable, privileged user change).
   * Client must call `POST /facility/session` with the password, then retry.
   */
  'auth.step_up_required': { status: 401, title: 'Confirm your password to continue' },
  /** A new password appears in a public breach corpus (HIBP / offline deny-list). */
  'auth.password_breached': { status: 400, title: 'Choose a different password' },
  /** WebAuthn is not configured on this deployment (missing RP ID / origin). */
  'auth.webauthn_unavailable': { status: 503, title: 'Passkeys are not available' },
  /** WebAuthn registration or assertion failed (bad challenge, verify failure, unknown credential). */
  'auth.webauthn_failed': { status: 401, title: 'Passkey verification failed' },
  'rate.limited': { status: 429, title: 'Too many requests' },

  // ── Validation ────────────────────────────────────────────────────────────
  // One code for every malformed request. The `errors` array says which field
  // and why; the endpoint already says what was being submitted.
  'validation.failed': { status: 400, title: 'Validation failed' },

  // ── Device enrolment ──────────────────────────────────────────────────────
  'enroll.missing_token': { status: 401, title: 'Enrolment token required' },
  'enroll.invalid_token': { status: 403, title: 'Enrolment token rejected' },
  // The device id is already registered to ANOTHER site. Enrolling would upsert a token onto that
  // site's device row and resolve to its tenant/role. 409, not 403: the request is
  // well-authenticated for the claimed site — it simply collides with a foreign device.
  'enroll.device_conflict': { status: 409, title: 'Device already registered to another site' },
  'enroll.installation_key_required': { status: 403, title: 'Installation key required' },
  'enroll.invalid_installation_key': { status: 403, title: 'Installation key rejected' },

  // ── Site (tenant) ─────────────────────────────────────────────────────────
  'site.not_found': { status: 404, title: 'Site not found' },
  'site.suspended': { status: 403, title: 'Site suspended' },
  /** Documents not yet checked by the operator — public booking and outward access stay closed. */
  'site.unverified': { status: 403, title: 'Site not yet verified' },
  /** Verify refused: the desk has no ready justificatif to review. */
  'site.verification_documents_required': {
    status: 409,
    title: 'At least one ready verification document is required',
  },
  'verification.not_found': { status: 404, title: 'Verification document not found' },
  'verification.not_ready': {
    status: 409,
    title: 'Verification document is not ready for download',
  },
  'verification.already_ready': {
    status: 409,
    title: 'Verification document is already ready',
  },
  'verification.already_verified': {
    status: 409,
    title: 'Verified facilities no longer accept new verification documents',
  },
  'site.metadata_mismatch': { status: 400, title: 'Site metadata mismatch' },
  'site.invalid_status': { status: 400, title: 'Unknown site status' },
  'site.security_corrupt': {
    status: 500,
    title: 'Site security settings are missing or corrupt',
  },
  // MFA (TOTP on a new workstation). Password succeeded; the second factor is still owed.
  'auth.mfa_required': { status: 401, title: 'Multi-factor authentication required' },
  'auth.mfa_enrollment_required': {
    status: 401,
    title: 'Multi-factor authentication enrollment required',
  },
  'auth.mfa_invalid': { status: 401, title: 'Multi-factor authentication failed' },
  'auth.mfa_ticket_invalid': { status: 401, title: 'Multi-factor challenge expired or unknown' },
  // The ticket took its last wrong code and is gone: the sign-in starts again.
  'auth.mfa_attempts_exhausted': {
    status: 401,
    title: 'Too many wrong codes for this multi-factor challenge',
  },
  // Too many wrong codes for this person across tickets. The password was right; saying
  // so tells nothing a ticket would not have told already.
  'auth.mfa_locked': { status: 429, title: 'Too many wrong multi-factor codes' },
  'security.mfa_site_required': {
    status: 403,
    title: 'The facility requires multi-factor authentication',
  },
  'security.mfa_admin_required': {
    status: 403,
    title: 'An administrator requires multi-factor authentication for this person',
  },
  // Self-service on the person's own authenticator.
  'mfa.not_enrolled': { status: 409, title: 'No authenticator is set up for this person' },
  'mfa.setup_expired': { status: 409, title: 'No pending authenticator to confirm' },
  // The platform operator resets administrators only; everyone else goes to their administrator.
  'mfa.reset_not_administrator': {
    status: 403,
    title: 'Only a facility administrator can be reset by the platform',
  },

  // ── Device ────────────────────────────────────────────────────────────────
  'device.not_found': { status: 404, title: 'Device not found' },

  // ── Security incident register ─────────────────────────────────
  'incident.not_found': { status: 404, title: 'Security incident not found' },
  // A closed incident is a record: it is not edited or reopened (open a new one).
  'incident.closed': { status: 409, title: 'The security incident is closed' },
  'incident.invalid_transition': {
    status: 409,
    title: 'A security incident only moves forward: open, contained, closed',
  },

  // ── Subject rights (erasure) ──────────────────────────────────────────────
  'subject.not_found': { status: 404, title: 'Subject not found' },
  'subject.invalid_id': { status: 400, title: 'Invalid subject identifier' },

  // ── Synchronisation ───────────────────────────────────────────────────────
  'sync.not_retryable': { status: 409, title: 'Change cannot be retried' },
  'sync.review_not_found': { status: 404, title: 'Review entry not found' },
  // A change whose siteId/deviceId contradicts the authenticated device.
  'sync.site_mismatch': { status: 403, title: 'Change site does not match device' },
  'sync.device_mismatch': { status: 403, title: 'Change device does not match device' },
  // A stored row would not decrypt. The pull FAILS rather than returning the rows that did:
  // a short answer is indistinguishable from "that is all there is", and the client would cache
  // the gap and move its cursor past it. Missing a record is a clinical risk, an error is not.
  'sync.entity_unreadable': { status: 500, title: 'Stored entity could not be decrypted' },

  // ── Warehouse OMOP archive ─────────────────────────────────────
  // 503: the operator configured no pseudonym secret, so no pseudonymised archive can be built.
  'data.omop_pseudonym_key_missing': {
    status: 503,
    title: 'OMOP pseudonymisation secret not configured',
  },
  // Fewer people permitted research than the archive floor: refusing beats singling them out.
  'data.omop_too_few_persons': { status: 409, title: 'Too few people for an OMOP archive' },

  // ── Attachments and object storage ────────────────────────────────────────
  'attachment.not_registered': { status: 404, title: 'Attachment not registered' },
  'attachment.not_ready': { status: 404, title: 'Attachment not ready' },
  'attachment.object_not_found': { status: 404, title: 'Attachment object not found' },
  'attachment.checksum_mismatch': { status: 400, title: 'Attachment checksum mismatch' },
  'attachment.size_mismatch': { status: 400, title: 'Attachment size mismatch' },
  // A `ready` attachment is immutable: its bytes were verified and are being served. Re-registering
  // it would reopen the upload and let a new PUT replace what other workstations already trust. The
  // uploader whose `complete` answer was lost gets this, and finishes with `complete` (idempotent).
  'attachment.already_ready': { status: 409, title: 'Attachment already verified' },
  // The Attachment entity was deleted or erased: terminal, the workstation stops retrying.
  'attachment.deleted': { status: 410, title: 'Attachment deleted' },
  // 500, not 4xx: the client did nothing wrong — the object store failed to apply the at-rest
  // encryption the bucket default promises. Refusing to bless the object as ready is fail-closed.
  'attachment.encryption_missing': {
    status: 500,
    title: 'Attachment stored without at-rest encryption',
  },
  'storage.disabled': { status: 503, title: 'Object storage disabled' },
  'storage.unavailable': { status: 503, title: 'Object storage unavailable' },

  // ── Request limits ────────────────────────────────────────────────────────
  'request.payload_too_large': { status: 413, title: 'Payload too large' },
  // 503, not 504: 504 is a GATEWAY reporting on something behind it, and we are the origin. 503
  // says "this server gave up on this request, try again" — which is exactly what the workstation
  // should do, and what its retry/backoff already understands. Carries `Retry-After`.
  'request.timeout': { status: 503, title: 'Request timed out' },
  'audit.batch_too_large': { status: 413, title: 'Audit batch too large' },

  // ── Patient self-booking ───────────────────────────────────────
  // The public page never receives a chart. These codes only say the slot or the
  // practitioner could not be booked.
  'booking.slot_taken': { status: 409, title: 'Slot no longer available' },
  'booking.unavailable': { status: 409, title: 'Slot is not open for booking' },
  'booking.practitioner_not_found': { status: 404, title: 'Practitioner not found' },
  'booking.not_found': { status: 404, title: 'Booking not found' },
  'booking.already_imported': { status: 409, title: 'Booking already attached to a chart' },
  'booking.not_configured': { status: 409, title: 'Facility not ready for online booking' },
  // The facility's policy closed online booking: the page shows it and says to call.
  'booking.closed': { status: 409, title: 'Online booking is closed at this facility' },
  'booking.motive_not_found': { status: 404, title: 'Visit motive not offered online' },
  // One phone number holds that many bookings the desk has not attached yet.
  'booking.too_many_pending': { status: 409, title: 'Too many pending bookings for this phone' },
  // The desk barred this number from online booking after repeated no-shows.
  'booking.blocked': { status: 409, title: 'Online booking is not open to this phone' },
  // A patient's own changes through their manage link. An expired link is unknown.
  'manage.not_found': { status: 404, title: 'Manage link not found' },
  'manage.too_late': { status: 409, title: 'Too late to change this appointment online' },
  'manage.pending': { status: 409, title: 'A change is already waiting for the facility' },
  'manage.busy': { status: 409, title: 'The facility is recording this booking; try again shortly' },
  // Text messages. The server's gateway is the operator's; the credit is the facility's.
  'sms.unavailable': { status: 409, title: 'This server sends no text messages' },
  'sms.no_credit': { status: 409, title: 'No text-message credit left' },
  'sms.receipt_invalid': { status: 401, title: 'Delivery receipt signature invalid' },
  // Product assistant (ADR 0022). The model is the operator's; the chart never rides this path.
  'assistant.unavailable': { status: 409, title: 'This server has no product assistant' },
  'assistant.provider_error': { status: 502, title: 'The assistant could not answer' },
  'assistant.refused': { status: 400, title: 'The assistant request was refused' },
  // Offers and demo requests — the operator's console.
  'plan.not_found': { status: 404, title: 'Plan not found' },
  'plan.id_taken': { status: 409, title: 'A plan already has this id' },
  /** A plan a facility holds is deactivated, never deleted: its contract would lose its terms. */
  'plan.in_use': { status: 409, title: 'Facilities hold this plan' },
  'lead.not_found': { status: 404, title: 'Demo request not found' },
  'keyvault.not_found': { status: 404, title: 'Facility key vault not found' },
  'keyvault.conflict': { status: 409, title: 'Facility key vault changed meanwhile' },
  'keyvault.forbidden': { status: 403, title: 'Key vault change not allowed for this account' },

  // ── One account across establishments ──────────────────────────
  'ecosystem.session_required': { status: 401, title: 'Account session required' },
  'ecosystem.session_invalid': { status: 401, title: 'Account session invalid or expired' },
  'ecosystem.unknown_account': { status: 404, title: 'Account not found' },
  'ecosystem.not_linked': { status: 404, title: 'Record is not linked to this account' },
  'ecosystem.link_conflict': { status: 409, title: 'Record is already linked to another account' },
  'ecosystem.membership_conflict': { status: 409, title: 'Membership already exists' },
  'ecosystem.grant_refused': { status: 403, title: 'Chart access was not granted' },
  // Entering an establishment and asking for access.
  'ecosystem.membership_required': { status: 403, title: 'No active membership in this establishment' },
  'ecosystem.invitation_not_found': { status: 404, title: 'No workplace is waiting for this answer' },
  'ecosystem.portal_closed': {
    status: 403,
    title: 'This establishment does not take part in the patient account',
  },
  'ecosystem.request_refused': { status: 403, title: 'Chart access request was not accepted' },
  'ecosystem.request_not_found': { status: 404, title: 'Chart access request not found' },
  // The people an account books for.
  'ecosystem.profile_not_found': { status: 404, title: 'No such person in this account' },
  'ecosystem.profile_exists': { status: 409, title: 'The account holder already has booking details' },
  'ecosystem.profiles_full': { status: 409, title: 'This account keeps no more people' },

  // ── Integrations: API keys and webhooks ───────────────────────
  'integrations.unknown_key': { status: 401, title: 'Integration key rejected' },
  'integrations.key_not_found': { status: 404, title: 'API key not found' },
  'integrations.webhook_not_found': { status: 404, title: 'Webhook not found' },
  // A webhook may only reach a public HTTPS host. 422, not 400: the URL is well formed;
  // where it points is what the server refuses.
  'integrations.webhook_url_refused': {
    status: 422,
    title: 'Webhook URL must be public HTTPS',
  },
  'integrations.webhook_url_unresolved': { status: 422, title: 'Webhook host name does not resolve' },
  'integrations.webhook_limit_reached': { status: 409, title: 'Too many webhooks for this facility' },

  // ── Data-subject requests ──────────────────────────────────────
  'subject.request_not_found': { status: 404, title: 'Subject request not found' },
  'subject.request_not_open': { status: 409, title: 'Subject request is no longer open' },
  // The account belongs to the person: staff cannot file its deletion on their behalf.
  'subject.account_deletion_patient_only': {
    status: 403,
    title: 'Account deletion is requested by the account holder',
  },

  // ── Users ─────────────────────────────────────────────────────────────────
  'user.username_taken': { status: 409, title: 'Username already taken' },
  'user.not_found': { status: 404, title: 'User not found' },

  // ── Database ──────────────────────────────────────────────────────────────
  // PostgreSQL does not answer: nothing is wrong with the request. Carries `Retry-After`. A
  // request cut off while it was saving may or may not have saved, as with `request.timeout`.
  'database.unavailable': { status: 503, title: 'Database unavailable' },

  // ── Catch-all ─────────────────────────────────────────────────────────────
  // The only problem an unknown exception may ever become. It says nothing about
  // what failed, deliberately: the detail belongs in our logs, under the trace
  // id, never in a response.
  'internal.unexpected_error': { status: 500, title: 'Internal server error' },
} as const satisfies Record<string, ProblemDefinition>

export type ProblemCode = keyof typeof PROBLEMS

/**
 * Codes attached to an individual field inside `ProblemDetails.errors`.
 * Kept coarse on purpose: the client needs enough to phrase a sentence, not a
 * transcript of the validator's internals.
 */
export type ValidationErrorCode =
  | 'validation.required'
  | 'validation.invalid_type'
  | 'validation.invalid_format'
  | 'validation.invalid_uuid_v4'
  | 'validation.invalid_integer'
  | 'validation.min_length'
  | 'validation.max_length'
  | 'validation.max_items'
  | 'validation.max_value'
  | 'validation.unknown_value'
  | 'validation.forbidden_credential'

/** One rejected field. `field` is a path (`changes[2].hlc`), never a value. */
export interface FieldError {
  readonly field: string
  readonly code: ValidationErrorCode
}

/** An RFC 9457 `application/problem+json` body. */
export interface ProblemDetails {
  readonly type: string
  readonly title: string
  readonly status: number
  readonly code: ProblemCode
  /** Correlates the response with the server logs for this request. */
  readonly trace_id?: string
  /** Present only on `validation.failed`. */
  readonly errors?: readonly FieldError[]
  /**
   * RFC 9457 extension member, only on `sync.not_retryable`: why the change was
   * refused. Already a stable code rather than prose, so the client translates it
   * exactly like `code`.
   */
  readonly reason?: ReviewReason
  /** RFC 9457 extension: short-lived MFA challenge after a successful password proof. */
  readonly mfaTicket?: string
  /** Present only on `auth.mfa_enrollment_required` — the secret is shown once. */
  readonly otpauthUrl?: string
  readonly totpSecret?: string
  /** True when the challenged person has at least one passkey (WebAuthn may finish the ticket). */
  readonly webauthnAvailable?: boolean
}

/** The media type RFC 9457 mandates for these bodies. */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

/**
 * Derived from the code rather than stored beside it, so the two can never
 * disagree: `auth.invalid_credentials` → `…/problems/auth-invalid-credentials`.
 */
export function problemType(code: ProblemCode): string {
  return PROBLEM_TYPE_BASE + code.replace(/[._]/g, '-')
}

/** Builds the body. Transport concerns (status header, trace id) belong to the caller. */
export function problemDetails(
  code: ProblemCode,
  options: {
    traceId?: string
    errors?: readonly FieldError[]
    reason?: ReviewReason
    mfaTicket?: string
    otpauthUrl?: string
    totpSecret?: string
    webauthnAvailable?: boolean
  } = {},
): ProblemDetails {
  const definition = PROBLEMS[code]
  return {
    type: problemType(code),
    title: definition.title,
    status: definition.status,
    code,
    ...(options.traceId ? { trace_id: options.traceId } : {}),
    ...(options.errors && options.errors.length > 0 ? { errors: options.errors } : {}),
    ...(options.reason ? { reason: options.reason } : {}),
    ...(options.mfaTicket ? { mfaTicket: options.mfaTicket } : {}),
    ...(options.otpauthUrl ? { otpauthUrl: options.otpauthUrl } : {}),
    ...(options.totpSecret ? { totpSecret: options.totpSecret } : {}),
    ...(options.webauthnAvailable ? { webauthnAvailable: true } : {}),
  }
}
