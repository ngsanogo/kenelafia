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
 * `err.message` — so the badge tooltip and the banner can share one i18n path without leaking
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
  return S.syncStatus.errorBanner
}

/**
 * The engine stopped because no person session is held or the server refused it.
 * Retrying cannot help — only the password can — so the banner offers to re-prove instead.
 */
export function isPersonSessionSyncError(lastError: string | null | undefined): boolean {
  return lastError != null && PERSON_SESSION_REFUSALS.has(lastError)
}
