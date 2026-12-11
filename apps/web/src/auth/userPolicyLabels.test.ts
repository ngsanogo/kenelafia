import { describe, expect, it } from 'vitest'
import { OVERRIDABLE_PERMISSIONS } from '@kenelafia/domain/userPolicyAdmin'
import { formatUserPolicyAuditReason, permissionLabel } from './userPolicyLabels'

describe('permissionLabel (moved from @kenelafia/domain)', () => {
  it('every overridable permission resolves past the raw-code fallback', () => {
    // Parity oracle across the package boundary: the overridable list lives in @kenelafia/domain,
    // the label map here. Adding a permission there without a label here echoes the code — red.
    for (const permission of OVERRIDABLE_PERMISSIONS) {
      expect(permissionLabel(permission).trim()).not.toBe('')
      expect(permissionLabel(permission), `${permission} has a label`).not.toBe(permission)
    }
  })
})

describe('formatUserPolicyAuditReason', () => {
  it('includes motif, granted and revoked labels in French', () => {
    const text = formatUserPolicyAuditReason({
      grant: ['billing:read'],
      revoke: ['billing:manage'],
      reason: 'Congé caisse',
    })
    expect(text).toContain('Congé caisse')
    expect(text).toMatch(/Accordé|facturation/i)
    expect(text).toMatch(/Retiré|caisse/i)
  })

  it('describes a full clear', () => {
    expect(formatUserPolicyAuditReason({ grant: [], revoke: [], cleared: true })).toMatch(/supprimées/i)
  })
})
