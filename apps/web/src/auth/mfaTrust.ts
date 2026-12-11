/**
 * "Remember this workstation" secrets.
 *
 * After a person proves the second factor, the server hands out a random secret once and keeps
 * only its hash for (establishment, workstation, person). Sending it back is what skips the code —
 * the device id alone never does, since it is not a secret.
 *
 * Kept in `localStorage`, not `sessionStorage` like the sync token, so signing out does not force
 * a code at the next sign-in. It proves possession of this browser profile only — not clinical
 * data, and useless without the password — and the server forgets it on revocation or reset.
 *
 * One entry per person per establishment. The account door does not know the facility user id
 * before it enters, so it looks the person up through the account login it last entered with.
 */

const KEY_PREFIX = 'kenelafia.mfaTrust.'
/** The server refuses longer values; anything longer here was not written by this module. */
const MAX_TOKEN_LENGTH = 128

interface SiteTrust {
  /** facility user id → secret */
  users: Record<string, string>
  /** account login → facility user id */
  accounts: Record<string, string>
}

function empty(): SiteTrust {
  return { users: {}, accounts: {} }
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' && entry.length > 0 && entry.length <= MAX_TOKEN_LENGTH) {
      out[key] = entry
    }
  }
  return out
}

function read(siteId: string): SiteTrust {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + siteId)
    if (!raw) return empty()
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return empty()
    const record = parsed as Record<string, unknown>
    return { users: stringRecord(record.users), accounts: stringRecord(record.accounts) }
  } catch {
    // Blocked or corrupt storage: nothing is remembered, so the server asks for a code. That is
    // the safe direction to fail in.
    return empty()
  }
}

function write(siteId: string, value: SiteTrust): void {
  try {
    localStorage.setItem(KEY_PREFIX + siteId, JSON.stringify(value))
  } catch {
    /* storage unavailable: the next sign-in on this workstation is simply challenged again */
  }
}

/** The secret this workstation holds for this person at this establishment, if any. */
export function loadMfaTrust(
  siteId: string | undefined,
  userId: string | undefined,
): string | undefined {
  if (!siteId || !userId) return undefined
  return read(siteId).users[userId]
}

/** Keep the secret the server just handed out (it replaces any earlier one for this person). */
export function saveMfaTrust(siteId: string, userId: string, token: string): void {
  if (!token || token.length > MAX_TOKEN_LENGTH) return
  const current = read(siteId)
  write(siteId, { ...current, users: { ...current.users, [userId]: token } })
}

/** Remember which facility user an account login entered as, for the next entry by account. */
export function rememberAccountEntry(siteId: string, accountLogin: string, userId: string): void {
  const current = read(siteId)
  write(siteId, { ...current, accounts: { ...current.accounts, [accountLogin]: userId } })
}

/** The secret for the person an account login entered as last time on this workstation. */
export function loadMfaTrustForAccount(siteId: string, accountLogin: string): string | undefined {
  const current = read(siteId)
  const userId = current.accounts[accountLogin]
  return userId ? current.users[userId] : undefined
}
