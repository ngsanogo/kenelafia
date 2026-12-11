import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionActor } from '@/auth/session'
import type { Permission } from '@kenelafia/api-contract'
import { formatUserPolicyAuditReason } from '@/auth/userPolicyLabels'
import { logAccessBestEffort } from '@/repo/accessLog'

/** Records a UserPolicy change in the local access log (§7.2 admin traceability). */
export async function logUserPolicyChange(
  rt: AppRuntime,
  admin: Session,
  targetUserId: string,
  detail: {
    grant: readonly Permission[]
    revoke: readonly Permission[]
    reason?: string
    cleared?: boolean
  },
): Promise<void> {
  const target = await rt.repos.users.get(targetUserId)
  await logAccessBestEffort(
    rt.db,
    {
      actor: sessionActor(admin),
      action: 'policy-change',
      targetType: 'UserPolicy',
      targetId: targetUserId,
      targetLabel: target?.name ?? targetUserId,
      reason: formatUserPolicyAuditReason(detail),
    },
    rt.keyProvider,
  )
}
