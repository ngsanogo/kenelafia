import { afterEach, describe, expect, it } from 'vitest'
import type { Role } from '@kenelafia/api-contract'
import type { Session } from '@/auth/session'
import { clearSyncToken, saveSyncToken } from '@/sync/config'
import { canDepositVerificationDocuments } from './verificationDesk'

/**
 * Who sees the verification-document panel. Sabotage: gate on a role list (a withdrawn right missed);
 * drop the sync-token check (offline workstation offers an unreachable desk).
 */
const SITE = 'site-verify'

function session(role: Role, overrides?: Session['permissionOverrides']): Session {
  return {
    user: { id: 'u1', username: 'cab', name: 'Cabinet', role },
    ctx: { siteId: SITE, deviceId: 'd1', userId: 'u1', role },
    permissionOverrides: overrides,
  } as unknown as Session
}

afterEach(() => clearSyncToken(SITE))

describe('canDepositVerificationDocuments', () => {
  it('follows the permission the server checks, not a list of jobs', () => {
    saveSyncToken('token', SITE)
    expect(canDepositVerificationDocuments(session('Midwife'), SITE)).toBe(true)
    expect(canDepositVerificationDocuments(session('MedicalSecretary'), SITE)).toBe(false)
    expect(
      canDepositVerificationDocuments(
        session('Midwife', { grant: [], revoke: ['verification:deposit'] }),
        SITE,
      ),
    ).toBe(false)
  })

  it('offers nothing on a workstation with no session on the server', () => {
    expect(canDepositVerificationDocuments(session('Midwife'), SITE)).toBe(false)
  })
})
