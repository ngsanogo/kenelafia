/** Create/reset strength only; hash, verify, and min length live in api-contract `password.ts`. */

import { accountPasswordIssue, type AccountPasswordIssue } from '@kenelafia/api-contract'

export type PasswordProblem = AccountPasswordIssue

export function passwordProblem(password: string): PasswordProblem | null {
  return accountPasswordIssue(password)
}

export function isAcceptablePassword(password: string): boolean {
  return passwordProblem(password) === null
}
