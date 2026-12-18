import { accountHref, clinicalRootHref, isAccountPath, navigatePro } from '@/app/proRoute'

/** True when the address is the person-account door (`/patient`, or `/pro/compte` for staff). */
export function isAccountRoute(pathname: string = window.location.pathname): boolean {
  return isAccountPath(pathname)
}

/** Open the account from the clinical shell. */
export function openAccount(): void {
  navigatePro(accountHref(), 'push')
}

/**
 * Leave for the clinical shell (facility entry on the same document). Ordinary exit: {@link leaveAccount}.
 */
export function closeAccount(): void {
  navigatePro(clinicalRootHref(), 'replace')
}

/** Leave the account for the public home (`/`), not the facility login. */
export function leaveAccount(): void {
  window.location.assign('/')
}
