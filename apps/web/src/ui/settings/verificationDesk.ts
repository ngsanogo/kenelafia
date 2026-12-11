import { sessionCan, type Session } from '@/auth/session'
import { loadSyncToken } from '@/sync/config'

/**
 * Whether this session may deposit verification documents: same `verification:deposit` the server
 * checks, plus a sync token — the desk is on the server; a role list of its own would diverge.
 */
export function canDepositVerificationDocuments(session: Session, siteId: string): boolean {
  return sessionCan(session, 'verification:deposit') && loadSyncToken(siteId) !== null
}
