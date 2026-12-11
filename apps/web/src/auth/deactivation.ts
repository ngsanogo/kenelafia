/**
 * Members whose account the server reported closed, as this workstation knows them.
 *
 * A closed member's own workstation can no longer pull the record that informs other stations, so
 * it remembers the server's refusal itself, heard by a sync or at sign-in, and blocks further
 * offline sign-in until the server admits the person again.
 *
 * Stored in `localStorage` (ids only, not patient data) so it survives a closed tab and power cut.
 */

/** The problem code the server answers for a deactivated person (`packages/api-contract`). */
export const USER_DEACTIVATED_CODE = 'auth.user_deactivated'

/** The problem code the server answers for a person past their last day (`accessEndsOn`). */
export const USER_ACCESS_ENDED_CODE = 'auth.user_access_ended'

/** The problem code the server answers for an account unused for too long (ADR 0004). */
export const ACCOUNT_INACTIVE_CODE = 'auth.account_inactive'

/**
 * The server's refusals that close an account for the person, remembered here alike so that their
 * offline sign-in is refused too.
 */
export const ACCOUNT_CLOSED_CODES: ReadonlySet<string> = new Set([
  USER_DEACTIVATED_CODE,
  USER_ACCESS_ENDED_CODE,
  ACCOUNT_INACTIVE_CODE,
])

const KEY_PREFIX = 'kenelafia.deactivatedUsers.'

function read(siteId: string): Set<string> {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + siteId)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [],
    )
  } catch {
    return new Set()
  }
}

function write(siteId: string, ids: Set<string>): void {
  try {
    if (ids.size === 0) localStorage.removeItem(KEY_PREFIX + siteId)
    else localStorage.setItem(KEY_PREFIX + siteId, JSON.stringify([...ids]))
  } catch {
    // Storage unavailable (private window, quota): the server still refuses the person, which is
    // the guarantee; this list only spares an offline sign-in that would sync nothing.
  }
}

export function rememberDeactivated(siteId: string, userId: string): void {
  const ids = read(siteId)
  if (ids.has(userId)) return
  ids.add(userId)
  write(siteId, ids)
}

export function forgetDeactivated(siteId: string, userId: string): void {
  const ids = read(siteId)
  if (!ids.delete(userId)) return
  write(siteId, ids)
}

export function isDeactivatedHere(siteId: string, userId: string): boolean {
  return read(siteId).has(userId)
}
