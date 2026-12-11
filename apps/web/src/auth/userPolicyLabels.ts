/**
 * UserPolicy display labels — i18n resolution for the pure override rules in
 * `@kenelafia/domain/userPolicyAdmin`, beside `roleLabel.ts`. Also builds the
 * human-readable audit reason persisted in the access log on every UserPolicy write.
 */
import { S, fmt } from '@/i18n'
import type { Permission } from '@kenelafia/api-contract'

/** French label for an overridable permission (i18n SSOT — admin UI + audit log). */
export function permissionLabel(permission: Permission): string {
  const labels: Partial<Record<Permission, string>> = {
    'billing:read': S.settings.policyPermBillingRead,
    'billing:manage': S.settings.policyPermBillingManage,
    'prescription:write': S.settings.policyPermPrescriptionWrite,
    'pharmacy:write': S.settings.policyPermPharmacyWrite,
    'patient:merge': S.settings.policyPermPatientMerge,
    'data:export': S.settings.policyPermDataExport,
    'research:read': S.settings.policyPermResearchRead,
    'research:export': S.settings.policyPermResearchExport,
  }
  return labels[permission] ?? permission
}

/** Human-readable audit reason for a UserPolicy write (persisted in access log). */
export function formatUserPolicyAuditReason(input: {
  grant: readonly Permission[]
  revoke: readonly Permission[]
  reason?: string
  cleared?: boolean
}): string {
  const parts: string[] = []
  if (input.reason?.trim()) {
    parts.push(fmt(S.settings.policyAuditReasonPrefix, { reason: input.reason.trim() }))
  }
  if (input.cleared) {
    parts.push(S.settings.policyAuditCleared)
  } else {
    if (input.grant.length > 0) {
      parts.push(
        fmt(S.settings.policyAuditGranted, {
          list: input.grant.map(permissionLabel).join(', '),
        }),
      )
    }
    if (input.revoke.length > 0) {
      parts.push(
        fmt(S.settings.policyAuditRevoked, {
          list: input.revoke.map(permissionLabel).join(', '),
        }),
      )
    }
  }
  return parts.join(' · ') || S.settings.policyAuditEmpty
}
