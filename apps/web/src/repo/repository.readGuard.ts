import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import { can, canWithOverrides, type Permission } from '@kenelafia/api-contract'
import type { ReadGuard } from '@/auth/readGuard'

/**
 * RBAC check for repository reads. Patient: server `canReadEntity` also admits `clinical:read`
 * (TechnicalSupport clinical stub without identity). Mirror that here — asserting only
 * `patient:read` would lock support out of every local Patient read after a projected pull.
 * Honour per-user grants/revokes the same way `assert` does for the primary permission.
 */
export function assertRepositoryReadAllowed(
  kind: SyncMeta['kind'],
  readPermission: Permission | undefined,
  readGuard: ReadGuard | undefined,
): void {
  if (!readPermission || !readGuard) return
  if (kind === 'Patient') {
    const scope = readGuard.current()
    if (scope?.kind === 'session') {
      const overrides = scope.ctx.permissionOverrides
      if (canWithOverrides(scope.ctx.role, overrides, 'patient:read')) {
        readGuard.assert('patient:read')
        return
      }
      // TechnicalSupport (and any role whose base table has clinical:read without
      // patient:read). A physician with patient:read revoked must still fail closed — that
      // revoke is not a promotion into the support profile.
      if (
        !can(scope.ctx.role, 'patient:read') &&
        canWithOverrides(scope.ctx.role, overrides, 'clinical:read')
      ) {
        readGuard.assert('clinical:read')
        return
      }
      readGuard.assert('patient:read')
      return
    }
  }
  readGuard.assert(readPermission)
}
