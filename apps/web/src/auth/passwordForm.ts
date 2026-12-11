import { S } from '@/i18n'
import { passwordProblem } from './passwordPolicy'

/** Maps password policy failures to user-facing i18n messages (forms). */
export function passwordValidationMessage(password: string, confirm: string): string | null {
  const issue = passwordProblem(password)
  if (issue === 'too-long') return S.enrollment.errPasswordLong
  if (issue === 'trivial') return S.enrollment.errPasswordWeak
  if (issue === 'breached') return S.enrollment.errPasswordBreached
  if (issue === 'no-letter') return S.enrollment.errPasswordNoLetter
  if (issue === 'no-digit') return S.enrollment.errPasswordNoDigit
  if (issue === 'too-short') return S.enrollment.errPassword
  if (issue) return S.enrollment.errPassword
  if (password !== confirm) return S.enrollment.errPasswordMismatch
  return null
}
