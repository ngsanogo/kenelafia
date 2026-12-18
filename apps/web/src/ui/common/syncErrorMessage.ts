import { S } from '@/i18n'
import { PERSON_SESSION_REFUSALS } from '@/sync/personSessionRenewal'
import {
  ACCOUNT_INACTIVE_CODE,
  USER_ACCESS_ENDED_CODE,
  USER_DEACTIVATED_CODE,
} from '@/auth/deactivation'
import { DEVICE_REVOKED_CODE } from '@/app/revocation'

/**
 * Maps SyncEngine `lastError` tokens to a caregiver-facing sentence.
 *
 * The engine stores stable machine tokens (`sync_timeout`, HTTP problem codes) — never free-form
 * `err.message` — so the bar's status and the note under it share one i18n path without leaking
 * internals to screen readers.
 */
export function userFacingSyncError(lastError: string | null | undefined): string | null {
  if (!lastError) return null
  if (lastError === 'sync_timeout') return S.syncStatus.timeoutError
  if (lastError === 'sync_partial') return S.syncStatus.partialFailureDetail
  if (isPersonSessionSyncError(lastError)) return S.syncStatus.personSessionExpired
  if (lastError === USER_DEACTIVATED_CODE) return S.syncStatus.accountDeactivated
  if (lastError === USER_ACCESS_ENDED_CODE) return S.syncStatus.accountAccessEnded
  if (lastError === ACCOUNT_INACTIVE_CODE) return S.syncStatus.accountInactive
  if (lastError === DEVICE_REVOKED_CODE) return S.syncStatus.workstationRevoked
  return S.syncStatus.failureDetail
}

/** A refusal about the person or the workstation: no further cycle lifts it, someone must act. */
const NEEDS_ACTION: ReadonlySet<string> = new Set([
  USER_DEACTIVATED_CODE,
  USER_ACCESS_ENDED_CODE,
  ACCOUNT_INACTIVE_CODE,
  DEVICE_REVOKED_CODE,
])

/**
 * Whether the person at the screen has something to do about this fault: confirm the password, or
 * see the administrator. Everything else (a slow network, a send that did not all land, a document
 * still to transfer) lifts by itself at the next cycle, so the bar's status says it and no note does.
 */
export function syncFaultNeedsAction(lastError: string | null | undefined): boolean {
  if (lastError == null) return false
  return isPersonSessionSyncError(lastError) || NEEDS_ACTION.has(lastError)
}

/**
 * The engine stopped because no person session is held or the server refused it.
 * Retrying cannot help — only the password can — so the banner offers to re-prove instead.
 */
export function isPersonSessionSyncError(lastError: string | null | undefined): boolean {
  return lastError != null && PERSON_SESSION_REFUSALS.has(lastError)
}
