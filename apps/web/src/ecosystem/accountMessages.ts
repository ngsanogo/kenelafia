import type { ProblemCode } from '@kenelafia/api-contract'
import { S } from '@/i18n'

/**
 * Account-door MFA refusals keyed by contract problem codes (lockout, dead challenge, …).
 */
const MFA_REFUSALS = [
  'auth.mfa_invalid',
  'auth.mfa_ticket_invalid',
  'auth.mfa_attempts_exhausted',
  'auth.mfa_locked',
] as const satisfies readonly ProblemCode[]

type MfaRefusal = (typeof MFA_REFUSALS)[number]

function isMfaRefusal(code: string): code is MfaRefusal {
  return (MFA_REFUSALS as readonly string[]).includes(code)
}

/**
 * Refusals after which the server deleted the challenge — return to the password form.
 */
export function mfaChallengeIsGone(code: string): boolean {
  return code === 'auth.mfa_ticket_invalid' || code === 'auth.mfa_attempts_exhausted'
}

/**
 * Account-door problem code → sentence on `/pro/compte`. Unmapped codes become "check what you entered".
 */
export function messageFor(code: string): string {
  if (code === 'user.username_taken') return S.ecosystem.taken
  if (code === 'ecosystem.grant_refused' || code === 'ecosystem.request_refused')
    return S.ecosystem.refused
  if (code === 'ecosystem.request_not_found') return S.ecosystem.requestGone
  if (code === 'ecosystem.not_linked') return S.ecosystem.requestNotLinked
  if (code === 'ecosystem.invitation_not_found' || code === 'ecosystem.membership_conflict')
    return S.ecosystem.invitationGone
  if (code === 'ecosystem.session_invalid' || code === 'ecosystem.session_required')
    return S.ecosystem.entryErrors['ecosystem.session_invalid']
  if (code === 'rate.limited') return S.ecosystem.requestTooMany
  if (code === 'ecosystem.offline' || code === 'request_failed') return S.ecosystem.offline
  if (code === 'auth.invalid_credentials') return S.login.passwordIncorrect
  if (isMfaRefusal(code)) return S.ecosystem.entryErrors[code]
  if (code === 'validation.failed') return S.ecosystem.weakPassword
  return S.ecosystem.invalid
}
