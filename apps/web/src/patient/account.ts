/**
 * Ecosystem session from `/pro/compte` in this tab (sessionStorage). Booking sends it so a signed-in
 * booking lands in the account; nothing else of the account is read here.
 */
const SESSION_KEY = 'kenelafia.ecosystem.session'

export function accountSession(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY)
  } catch {
    return null
  }
}
