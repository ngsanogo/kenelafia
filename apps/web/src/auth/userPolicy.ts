import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import {
  type Role,
  type Permission,
  can,
  canWithOverrides,
  assertPermissionForContext,
} from '@kenelafia/api-contract'
import { logUserPolicyChange } from './userPolicyAudit'

export interface StoredUserPolicy {
  userId: string
  grant: Permission[]
  revoke: Permission[]
  reason?: string
  managedBy?: string
}

export async function loadUserPolicy(rt: AppRuntime, userId: string): Promise<StoredUserPolicy | null> {
  const rec = await rt.repos.userPolicies.get(userId)
  if (!rec || rec.deletedAt) return null
  return {
    userId: rec.userId,
    grant: (rec.grant ?? []).filter(isPermission),
    revoke: (rec.revoke ?? []).filter(isPermission),
    reason: rec.reason,
    managedBy: rec.managedBy,
  }
}

/** User ids with active grant/revoke overrides (for admin user list badge). */
export async function activeUserPolicyIds(rt: AppRuntime): Promise<Set<string>> {
  const rows = await rt.repos.userPolicies.listActive()
  const ids = new Set<string>()
  for (const row of rows) {
    const grant = (row.grant ?? []).filter(isPermission)
    const revoke = (row.revoke ?? []).filter(isPermission)
    if (grant.length > 0 || revoke.length > 0) ids.add(row.userId)
  }
  return ids
}

export async function upsertUserPolicy(
  rt: AppRuntime,
  admin: Session,
  input: StoredUserPolicy,
): Promise<void> {
  if (!can(admin.user.role, 'admin:access')) assertPermissionForContext(admin.ctx, 'user:manage')
  if (input.grant.length === 0 && input.revoke.length === 0) {
    await clearUserPolicy(rt, admin, input.userId, input.reason)
    return
  }
  const id = input.userId
  const existing = await rt.repos.userPolicies.get(id)
  const patch = {
    userId: input.userId,
    grant: input.grant,
    revoke: input.revoke,
    reason: input.reason,
    managedBy: input.managedBy ?? admin.user.id,
  } as const

  if (!existing) {
    await rt.repos.userPolicies.create(
      {
        id,
        userId: input.userId,
        grant: input.grant,
        revoke: input.revoke,
        reason: input.reason,
        managedBy: input.managedBy ?? admin.user.id,
      },
      admin.ctx,
    )
  } else {
    await rt.repos.userPolicies.update(id, patch, admin.ctx)
  }
  await logUserPolicyChange(rt, admin, input.userId, {
    grant: input.grant,
    revoke: input.revoke,
    reason: input.reason,
  })
}

/** Removes all overrides for a user (soft-delete). Idempotent. */
export async function clearUserPolicy(
  rt: AppRuntime,
  admin: Session,
  userId: string,
  reason?: string,
): Promise<void> {
  if (!can(admin.user.role, 'admin:access')) assertPermissionForContext(admin.ctx, 'user:manage')
  const existing = await rt.repos.userPolicies.get(userId)
  if (!existing || existing.deletedAt) return
  await rt.repos.userPolicies.softDelete(userId, 'UserPolicy cleared by admin', admin.ctx)
  await logUserPolicyChange(rt, admin, userId, {
    grant: [],
    revoke: [],
    reason,
    cleared: true,
  })
}

export function canPolicy(role: Role, policy: StoredUserPolicy | null, permission: Permission): boolean {
  return canWithOverrides(role, policy, permission)
}

function isPermission(p: unknown): p is Permission {
  return typeof p === 'string'
}
