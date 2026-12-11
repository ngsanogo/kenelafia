/**
 * What a workstation does once the facility revoked it: the server answers `auth.device_revoked` to
 * the revoked token, and enrolling again is exactly what must not happen. The workstation erases its
 * sealed database for that facility and every facility secret this browser keeps, then shows the
 * facility list. Unsent changes are lost — the server refuses them anyway.
 */
import { deleteWorkspaceData } from './workspaces'

/** The problem code the server answers for a revoked workstation (`packages/api-contract`). */
export const DEVICE_REVOKED_CODE = 'auth.device_revoked'

/**
 * Every per-facility value this browser keeps in `localStorage` is named `kenelafia.<what>.<siteId>`
 * — the booking board and its inbox (which holds patients' names in clear until the desk attaches
 * them), the "remember this workstation" secrets, the members known deactivated. Matching the shape,
 * rather than listing the keys, means a key added later is erased too.
 */
export function forgetFacilityInThisBrowser(siteId: string): void {
  try {
    const suffix = `.${siteId}`
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith('kenelafia.') && key.endsWith(suffix)) doomed.push(key)
    }
    for (const key of doomed) localStorage.removeItem(key)
  } catch {
    // Storage unavailable: nothing was kept there, so nothing is left behind.
  }
}

/** Erase the facility's database and browser secrets. The caller has closed the session first. */
export async function eraseRevokedWorkstation(dbName: string, siteId: string): Promise<void> {
  forgetFacilityInThisBrowser(siteId)
  await deleteWorkspaceData(dbName)
}
