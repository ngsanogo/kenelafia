import { describe, it, expect } from 'vitest'
import {
  OVERRIDABLE_PERMISSIONS,
  policyArraysFromModes,
  policyModesFromArrays,
  effectiveRightsRows,
  type EffectiveRightRow,
} from './userPolicyAdmin'

describe('policyArraysFromModes', () => {
  it('builds grant and revoke lists from form modes', () => {
    expect(
      policyArraysFromModes({
        'patient:merge': 'grant',
        'billing:manage': 'revoke',
      }),
    ).toEqual({ grant: ['patient:merge'], revoke: ['billing:manage'] })
  })

  it('ignores default mode permissions', () => {
    expect(policyArraysFromModes({ 'pharmacy:write': 'default' })).toEqual({ grant: [], revoke: [] })
  })
})

describe('policyModesFromArrays', () => {
  it('round-trips with policyArraysFromModes', () => {
    const modes = { 'billing:manage': 'grant' as const, 'pharmacy:write': 'revoke' as const }
    const arrays = policyArraysFromModes(modes)
    expect(policyModesFromArrays('Nurse', arrays.grant, arrays.revoke)).toEqual(modes)
  })

  it('shows a stored grant the role cannot receive as the role leaves it', () => {
    // A cashier given the pharmacy before ADR 0015; a physician holds the till already.
    expect(policyModesFromArrays('Cashier', ['pharmacy:write'], [])).toEqual({})
    expect(policyModesFromArrays('Physician', ['billing:manage'], [])).toEqual({})
  })

  it('shows a right both granted and withdrawn as withdrawn, which is how it is applied', () => {
    expect(policyModesFromArrays('Nurse', ['billing:manage'], ['billing:manage'])).toEqual({
      'billing:manage': 'revoke',
    })
  })
})

/**
 * Truth tables below are written BY HAND from `ROLE_PERMISSIONS` (packages/api-contract/src/rbac.ts),
 * never computed by calling the code under test — comparing `effectiveRightsRows` to the expression
 * it uses internally would stay green even with RBAC gutted. If `ROLE_PERMISSIONS` changes, these
 * tables MUST go red: this screen tells an admin what a user can really do, so a silent drift here is
 * a security defect.
 */
const roleHasByPermission = (rows: readonly EffectiveRightRow[]): Record<string, boolean> =>
  Object.fromEntries(rows.map((r) => [r.permission, r.roleHas]))

const effectiveByPermission = (rows: readonly EffectiveRightRow[]): Record<string, boolean> =>
  Object.fromEntries(rows.map((r) => [r.permission, r.effectiveHas]))

describe('effectiveRightsRows', () => {
  it('lists every overridable permission exactly once, in a stable order', () => {
    expect(effectiveRightsRows('Physician', [], []).map((r) => r.permission)).toEqual([
      'billing:read',
      'billing:manage',
      'prescription:write',
      'pharmacy:write',
      'patient:merge',
      'data:export',
      'research:read',
      'research:export',
    ])
  })

  it('reports the bare rights of a Physician without any override', () => {
    // Physician = MEDICAL_STAFF + billing:manage + report:cosign. No governance, no merge.
    expect(roleHasByPermission(effectiveRightsRows('Physician', [], []))).toEqual({
      'billing:read': true,
      'billing:manage': true,
      'prescription:write': true,
      'pharmacy:write': true,
      'patient:merge': false,
      'data:export': false,
      'research:read': false,
      'research:export': false,
    })
  })

  it('reports the bare rights of technical support — none of them overridable, so every row is off', () => {
    const rows = effectiveRightsRows('TechnicalSupport', [], [])
    expect(rows.every((r) => !r.roleHas)).toBe(true)
    expect(rows.every((r) => !r.effectiveHas)).toBe(true)
    expect(rows.every((r) => !r.overridden)).toBe(true)
  })

  it('marks the till as overridden when granted to a nurse', () => {
    const rows = effectiveRightsRows('Nurse', ['billing:manage'], [])
    const till = rows.find((r) => r.permission === 'billing:manage')
    expect(till?.roleHas).toBe(false)
    expect(till?.effectiveHas).toBe(true)
    expect(till?.overridden).toBe(true)
    // Granting one permission must not move any other row.
    expect(rows.filter((r) => r.overridden).map((r) => r.permission)).toEqual(['billing:manage'])
  })

  it('a grant adds, a revoke removes, and untouched rows keep the role value', () => {
    const rows = effectiveRightsRows('Physician', ['patient:merge'], ['pharmacy:write'])
    expect(effectiveByPermission(rows)).toEqual({
      'billing:read': true,
      'billing:manage': true,
      'prescription:write': true,
      'pharmacy:write': false, // revoked
      'patient:merge': true, // granted
      'data:export': false,
      'research:read': false,
      'research:export': false,
    })
    expect(rows.filter((r) => r.overridden).map((r) => r.permission)).toEqual([
      'pharmacy:write',
      'patient:merge',
    ])
  })

  it('does not offer billing:reverse on the policy form (CAI-06 — role change is the path)', () => {
    // Not overridable. The admin UI must not even list the checkbox; GRANTABLE_PERMISSIONS
    // leaves out a crafted grant if one arrives on the wire.
    expect(OVERRIDABLE_PERMISSIONS).not.toContain('billing:reverse')
  })

  /**
   * Separation of duties (rbac.ts GRANTABLE_PERMISSIONS): `research:export` is on the form to be
   * withdrawn, and can NEVER be conferred by an override — only by the role. The screen must show it
   * still absent whatever a stored policy says.
   */
  it('shows research:export as still ABSENT after granting it — an override can never confer it', () => {
    const rows = effectiveRightsRows('Physician', ['research:export'], [])
    const research = rows.find((r) => r.permission === 'research:export')
    expect(research?.roleHas).toBe(false)
    expect(research?.effectiveHas).toBe(false)
    expect(research?.overridden).toBe(false)
  })

  it('honours a REVOKE of research:export for a role that carries it (reducing access is always safe)', () => {
    const withoutOverride = effectiveRightsRows('ItAdmin', [], [])
    expect(withoutOverride.find((r) => r.permission === 'research:export')?.effectiveHas).toBe(true)

    const revoked = effectiveRightsRows('ItAdmin', [], ['research:export'])
    const research = revoked.find((r) => r.permission === 'research:export')
    expect(research?.roleHas).toBe(true)
    expect(research?.effectiveHas).toBe(false)
    expect(research?.overridden).toBe(true)
  })

  it('lets revoke win over grant for the same permission (the safe direction)', () => {
    const rows = effectiveRightsRows('Physician', ['patient:merge'], ['patient:merge'])
    expect(rows.find((r) => r.permission === 'patient:merge')?.effectiveHas).toBe(false)
  })

  it('sets overridden if and only if the override actually changed the answer', () => {
    // Granting something the role ALREADY has changes nothing — the row must not claim an override.
    const rows = effectiveRightsRows('Physician', ['billing:read'], [])
    const billing = rows.find((r) => r.permission === 'billing:read')
    expect(billing?.roleHas).toBe(true)
    expect(billing?.effectiveHas).toBe(true)
    expect(billing?.overridden).toBe(false)
  })
})
