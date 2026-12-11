const SITE_ENROLL_TOKEN_KEY = 'kenelafia.sync.siteEnrollToken'

export function loadSiteEnrollToken(): string | null {
  try {
    return sessionStorage.getItem(SITE_ENROLL_TOKEN_KEY)
  } catch {
    return null
  }
}
