import { useEffect } from 'react'
import { ACCOUNT_CLOSED_CODES, rememberDeactivated } from '@/auth/deactivation'

/**
 * Closes the session when the server reports that the facility deactivated the person signed in
 * here, or that their last day has passed, and remembers it so this workstation refuses their
 * offline sign-in too. Retrying cannot help and re-enrolling must not be offered: only the
 * administrator can undo it.
 */
export function useDeactivationSignOut(
  lastError: string | null | undefined,
  siteId: string,
  userId: string,
  signOut: () => void,
): void {
  useEffect(() => {
    if (!lastError || !ACCOUNT_CLOSED_CODES.has(lastError)) return
    rememberDeactivated(siteId, userId)
    signOut()
  }, [lastError, siteId, userId, signOut])
}
