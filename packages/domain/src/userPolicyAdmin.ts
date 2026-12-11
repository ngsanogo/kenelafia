/**
 * UserPolicy admin rules — overridable permissions and grant/revoke combine. Labels live in
 * `apps/web/src/auth/userPolicyLabels.ts`.
 */
import type { Permission, Role } from '@kenelafia/api-contract'
import { can, canWithOverrides } from '@kenelafia/api-contract'

/**
 * Permissions eligible for per-user grant/revoke overrides (UserPolicy admin UI).
 * Admin-only permissions (settings, user management) are excluded — role change is the path.
 */
export const OVERRIDABLE_PERMISSIONS: readonly Permission[] = [
  'billing:read',
  'billing:manage',
  'prescription:write',
  'pharmacy:write',
  'patient:merge',
  'data:export',
  'research:read',
  'research:export',
] as const

export type PolicyOverrideMode = 'default' | 'grant' | 'revoke'

/** Derives grant/revoke arrays from per-permission override modes (SSOT for the admin form). */
export function policyArraysFromModes(
  modes: Readonly<Partial<Record<Permission, PolicyOverrideMode>>>,
): { grant: Permission[]; revoke: Permission[] } {
  const grant: Permission[] = []
  const revoke: Permission[] = []
  for (const perm of OVERRIDABLE_PERMISSIONS) {
    const mode = modes[perm] ?? 'default'
    if (mode === 'grant') grant.push(perm)
    else if (mode === 'revoke') revoke.push(perm)
  }
  return { grant, revoke }
}

/** Builds form modes from stored grant/revoke (grant wins if both were erroneously set). */
export function policyModesFromArrays(
  grant: readonly Permission[],
  revoke: readonly Permission[],
): Partial<Record<Permission, PolicyOverrideMode>> {
  const grantSet = new Set(grant)
  const revokeSet = new Set(revoke)
  const modes: Partial<Record<Permission, PolicyOverrideMode>> = {}
  for (const perm of OVERRIDABLE_PERMISSIONS) {
    if (grantSet.has(perm)) modes[perm] = 'grant'
    else if (revokeSet.has(perm)) modes[perm] = 'revoke'
  }
  return modes
}

export interface EffectiveRightRow {
  permission: Permission
  roleHas: boolean
  effectiveHas: boolean
  overridden: boolean
}

/** Rows for the admin effective-rights preview (overridable permissions only). */
export function effectiveRightsRows(
  role: Role,
  grant: readonly Permission[],
  revoke: readonly Permission[],
): EffectiveRightRow[] {
  const overrides = { grant, revoke }
  return OVERRIDABLE_PERMISSIONS.map((perm) => {
    const roleHas = can(role, perm)
    const effectiveHas = canWithOverrides(role, overrides, perm)
    return { permission: perm, roleHas, effectiveHas, overridden: roleHas !== effectiveHas }
  })
}
