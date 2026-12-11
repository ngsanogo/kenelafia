import { describe, expect, it } from 'vitest'
import { S } from '@/i18n'
import { userFacingSyncError } from './syncErrorMessage'

describe('userFacingSyncError', () => {
  it('maps sync_timeout to the localized timeout sentence', () => {
    expect(userFacingSyncError('sync_timeout')).toBe(S.syncStatus.timeoutError)
  })

  it('maps sync_partial to the localized partial-failure sentence', () => {
    expect(userFacingSyncError('sync_partial')).toBe(S.syncStatus.partialFailureDetail)
  })

  it('tells a deactivated account from one whose last day has passed', () => {
    expect(userFacingSyncError('auth.user_deactivated')).toBe(S.syncStatus.accountDeactivated)
    expect(userFacingSyncError('auth.user_access_ended')).toBe(S.syncStatus.accountAccessEnded)
    expect(userFacingSyncError('auth.account_inactive')).toBe(S.syncStatus.accountInactive)
  })

  it('maps other tokens to the generic sync banner — never the raw token', () => {
    const shown = userFacingSyncError('HTTP 503')
    expect(shown).toBe(S.syncStatus.errorBanner)
    expect(shown).not.toContain('503')
  })

  it('returns null when there is no error', () => {
    expect(userFacingSyncError(null)).toBeNull()
    expect(userFacingSyncError(undefined)).toBeNull()
  })
})
