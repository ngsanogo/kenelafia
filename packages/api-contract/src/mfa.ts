/** Longest TOTP code a route accepts on the wire; a real one is six digits (RFC 6238). */
export const MFA_CODE_MAX_LENGTH = 16

/** Longest ticket or "remember this workstation" secret accepted on the wire (43 when minted). */
export const MFA_TOKEN_MAX_LENGTH = 128

/**
 * Per-person MFA mode (administrator-set): `inherit` follows the facility flag, `required`
 * forces MFA, `off` exempts — unless `mfaMandatory`, which no personal setting overrides.
 */
export const MFA_MODES = ['inherit', 'required', 'off'] as const
export type MfaMode = (typeof MFA_MODES)[number]

export function isMfaMode(value: unknown): value is MfaMode {
  return value === 'inherit' || value === 'required' || value === 'off'
}

/** Who imposes the second factor on a person: the facility, an administrator, or nobody. */
export type MfaRequirement = 'site' | 'administrator' | null

/**
 * Who requires this person to use a second factor. An explicit personal `required` names the
 * administrator, even when the facility flag is also on: that is the setting a self-disable would
 * have to undo, and only an administrator can.
 */
export function mfaRequirement(siteEnabled: boolean, mode: MfaMode, mandatory = false): MfaRequirement {
  if (mode === 'required') return 'administrator'
  // Facility-wide mandate wins over a personal `off` exemption.
  if (mandatory) return 'site'
  if (mode === 'off') return null
  return siteEnabled ? 'site' : null
}

/** Site-wide on + inherit, or an explicit personal `required`, means the second factor is owed. */
export function mfaRequiredForUser(siteEnabled: boolean, mode: MfaMode, mandatory = false): boolean {
  return mfaRequirement(siteEnabled, mode, mandatory) !== null
}

/**
 * Challenge owed on an unremembered workstation: required by policy, or the person enrolled
 * themselves. `off` exempts from the requirement only — it does not disarm a factor they chose.
 */
export function mfaChallengeOwed(
  siteEnabled: boolean,
  mode: MfaMode,
  enrolled: boolean,
  mandatory = false,
): boolean {
  return enrolled || mfaRequiredForUser(siteEnabled, mode, mandatory)
}

export interface FacilityMfaUserSummary {
  userId: string
  username: string
  name: string
  mfaMode: MfaMode
  totpEnrolled: boolean
  /** True when the person has at least one registered passkey. */
  passkeyEnrolled: boolean
  /**
   * Instant of the last password the server accepted, at sign-in or at unlock (`null` if never).
   * Shown on the Users roster so an idle cut-off is operable; stripped from sync payloads.
   */
  lastSuccessfulLoginAt: string | null
  /** The server refuses this account for going unused (ADR 0004). Absent from an older server. */
  idle?: boolean
}

export interface FacilityMfaUsersResponse {
  users: FacilityMfaUserSummary[]
  siteEnabled: boolean
  /** The facility made the second factor mandatory for every account: no `off` exemption stands. */
  siteMandatory: boolean
  serverTime: string
}

export interface FacilityMfaModePatch {
  mfaMode: MfaMode
}

/** The signed-in person's own second-factor state (`GET /facility/mfa`). */
export interface FacilityMfaStatusResponse {
  enrolled: boolean
  mfaMode: MfaMode
  siteEnabled: boolean
  /** Non-null when the person may not turn the second factor off themselves. */
  requiredBy: MfaRequirement
  serverTime: string
}

/** A passkey's answer to a challenge the server issued. */
export interface PasskeyAnswer {
  /** The string returned inside the begin options. */
  challenge: string
  /** The authenticator assertion JSON from the browser. */
  response: Record<string, unknown>
}

/**
 * The second factor a person already holds, shown again before it is replaced, removed, or joined by
 * another one: a session alone changes none of them. One of the two when the person holds any;
 * neither when they hold none. `webauthn` answers `/facility/mfa/webauthn/prove/begin`.
 */
export interface FacilityMfaProof {
  /** A code of the authenticator app in use. */
  currentCode?: string
  webauthn?: PasskeyAnswer
}

/** The candidate secret, shown once. It becomes active only on `/facility/mfa/confirm`. */
export interface FacilityMfaSetupResponse {
  totpSecret: string
  otpauthUrl: string
  /** The candidate is dropped if not confirmed by then. */
  expiresAt: string
  serverTime: string
}

export interface FacilityMfaCodeRequest {
  code: string
}

/** Confirming an authenticator on this workstation also remembers this workstation. */
export interface FacilityMfaConfirmResponse {
  mfaTrustToken: string
  serverTime: string
}

/**
 * Second step of a challenged sign-in (`POST /facility/mfa/complete`).
 * Exactly one of `code` (TOTP) or `webauthn` (passkey assertion) must be present.
 */
export interface FacilityMfaCompleteRequest {
  ticket: string
  /** Six-digit TOTP — mutually exclusive with `webauthn`. */
  code?: string
  /** Passkey assertion — mutually exclusive with `code`. */
  webauthn?: PasskeyAnswer
}

/**
 * Platform operator: reset the authenticator of a facility ADMINISTRATOR who can no longer sign
 * in. Other people are reset by their facility's administrator.
 */
export interface PlatformMfaResetRequest {
  username: string
}
