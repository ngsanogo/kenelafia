import { clinicalRootHref, isPlatformPath, navigatePro } from '@/app/proRoute'
import {
  demoFacilityByDbName,
  demoFacilityId,
  isDemoBootstrapEnabled,
  isE2eEnrollmentBundle,
} from '@/demo/config'

/** Whether local workspace creation/deletion is allowed without platform provisioning. */
export function allowLocalWorkspaceManagement(): boolean {
  // A demo with a server facility signs in like production, so it opens establishments
  // like production too: the gates below must agree.
  if (demoFacilityId()) return false
  if (isDemoBootstrapEnabled()) return true
  // E2E enrollment specs (outside demo bundle): direct local enrollment, no platform key.
  return isE2eEnrollmentBundle()
}

/**
 * What a workstation shows for an establishment it holds no data of yet: the demo's own
 * practice is prepared behind the splash; any other establishment is reached the production way —
 * its identifier and password find it — or enrolled locally where the build manages establishments
 * itself.
 */
export function firstSignInDoor(
  dbName: string,
): 'demo-preparing' | 'facility-login' | 'local-enrollment' {
  if (isDemoBootstrapEnabled() && demoFacilityByDbName(dbName)) return 'demo-preparing'
  return allowLocalWorkspaceManagement() ? 'local-enrollment' : 'facility-login'
}

/**
 * Production mode: first sign-in goes to the server; demo uses local bootstrap. The E2E bundle is
 * exempt for the same reason the demo bundle is: `allowLocalWorkspaceManagement` already lets it
 * enrol a workstation locally, so routing it through the production facility-login path would
 * contradict that.
 */
export function requiresPlatformProvisioning(): boolean {
  // A demo with a server facility signs in like production: that is its whole point.
  if (demoFacilityId()) return true
  return !isDemoBootstrapEnabled() && !isE2eEnrollmentBundle()
}

export function isPlatformConsoleRoute(): boolean {
  return isPlatformPath()
}

export function leavePlatformConsole(): void {
  navigatePro(clinicalRootHref(), 'replace')
}
