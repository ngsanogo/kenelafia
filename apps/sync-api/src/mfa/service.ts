/**
 * Facility TOTP MFA. Challenge when `mfaChallengeOwed` and the workstation has no remember-me
 * token (device id alone never skips — it travels in every sync). Wrong codes hit both the ticket
 * budget and `facility-mfa` lockout. Secrets are payload-keyring field envelopes (`secretRekey.ts`).
 */
export { MAX_TICKET_ATTEMPTS, MAX_MFA_TOKEN_LENGTH } from './service/helpers.js'
export type { MfaDoor } from './service/helpers.js'
export {
  gateSecondFactor,
  findOpenChallenge,
  discardChallenge,
  redeemChallenge,
  settleChallenge,
  redeemChallengeWithWebAuthn,
} from './service/challenge.js'
export { rememberWorkstation } from './service/trust.js'
export { auditCompletedEntry, recordProvenSignIn } from './service/audit.js'
export {
  readOwnMfaStatus,
  startOwnEnrollment,
  confirmOwnEnrollment,
  disableOwnMfa,
  proveSecondFactor,
  removeOwnPasskey,
  type SecondFactorProof,
} from './service/enrollment.js'
export {
  listMfaUsers,
  setUserMfaMode,
  resetUserMfa,
  resetAdministratorMfaByPlatform,
} from './service/admin.js'
