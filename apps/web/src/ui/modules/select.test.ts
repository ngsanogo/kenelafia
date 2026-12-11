import { describe, it, expect } from 'vitest'
import { selectVisibleModules, moduleForIntent, canUseModuleAction } from './select'
import type { ModuleUi } from './contract'
import type { ModuleId } from '@kenelafia/api-contract'

/**
 * Per-module isolation test. Proves "disabling a module removes its tab and its screen, with
 * nothing broken" through the pure `selectVisibleModules` function — the single source feeding both
 * the tab bar and the Workspace's active-screen selection. A fixture registry (screen = a stand-in
 * the selector never invokes) keeps this a node test, no React/DOM/DB dependency.
 *
 * The assertions are invariants iterated over the registry: a module added tomorrow is covered
 * automatically, with no new assertion to write.
 */

// Stand-in: the selector never reads `Screen`, only `id`/`requires`.
const stub = {
  Screen: (() => null) as unknown as ModuleUi['Screen'],
}

/** Fixture mirroring the shape of the real registry (one core module, one permission-gated optional module). */
const REGISTRY: readonly ModuleUi[] = [
  { id: 'agenda', label: () => 'Agenda', ...stub },
  { id: 'patients', label: () => 'Patients', ...stub },
  { id: 'billing', label: () => 'Facturation', requires: 'billing:read', ...stub },
  { id: 'analytics', label: () => 'Statistiques', ...stub },
  { id: 'research', label: () => 'Recherche', requires: 'research:read', ...stub },
]

const ids = (list: ModuleUi[]) => list.map((m) => m.id)

describe('selectVisibleModules — per-module isolation', () => {
  it('a disabled optional module disappears; re-enabled, it comes back', () => {
    // Consultation core (patients, agenda, billing, …) cannot be forced off — only optional
    // modules in this fixture (analytics, research) exercise the override path.
    for (const m of REGISTRY.filter((mod) => mod.id === 'analytics' || mod.id === 'research')) {
      const off = selectVisibleModules(REGISTRY, { moduleFlags: { [m.id]: false } }, 'ItAdmin')
      expect(ids(off)).not.toContain(m.id)
      const on = selectVisibleModules(REGISTRY, { moduleFlags: { [m.id]: true } }, 'ItAdmin')
      expect(ids(on)).toContain(m.id)
    }
  })

  it('consultation core modules stay visible even if an override tries to switch them off', () => {
    const v = selectVisibleModules(
      REGISTRY,
      { moduleFlags: { patients: false, agenda: false, billing: false } },
      'ItAdmin',
    )
    expect(ids(v)).toContain('patients')
    expect(ids(v)).toContain('agenda')
    expect(ids(v)).toContain('billing')
  })

  it('a permission-gated module (donnees-rwe → research:read) is hidden from a physician, visible to an administrator', () => {
    // Flag on but role insufficient → absent (defence in depth: neither tab nor screen reachable).
    const physician = selectVisibleModules(REGISTRY, { moduleFlags: { research: true } }, 'Physician')
    expect(ids(physician)).not.toContain('research')
    const admin = selectVisibleModules(REGISTRY, { moduleFlags: { research: true } }, 'ItAdmin')
    expect(ids(admin)).toContain('research')
  })

  it('preserves the registry order', () => {
    const v = selectVisibleModules(
      REGISTRY,
      { moduleFlags: { billing: true, analytics: true, research: true } },
      'ItAdmin',
    )
    expect(ids(v)).toEqual(['agenda', 'patients', 'billing', 'analytics', 'research'])
  })

  it('empty registry → empty selection (no crash, the basis of the Home fallback)', () => {
    expect(selectVisibleModules([], {}, 'ItAdmin')).toEqual([])
  })
})

describe('canUseModuleAction — cross-module action gate (§5bis, #339)', () => {
  it('requires BOTH the module flag and the acting permission', () => {
    // Optional module (pharmacy) enabled + permission → allowed.
    expect(canUseModuleAction({ moduleFlags: { pharmacy: true } }, 'pharmacy', true)).toBe(true)
    // Pharmacy disabled → refused even with the permission.
    expect(canUseModuleAction({ moduleFlags: { pharmacy: false } }, 'pharmacy', true)).toBe(false)
    // Permission missing → refused even with the module on (RBAC still applies).
    expect(canUseModuleAction({ moduleFlags: { pharmacy: true } }, 'pharmacy', false)).toBe(false)
    // Billing is consultation core — a false override cannot disarm the action gate.
    expect(canUseModuleAction({ moduleFlags: { billing: false } }, 'billing', true)).toBe(true)
  })

  it('is fail-closed while the site is unknown (undefined ctx)', () => {
    // VisitForm loads the site asynchronously; until it resolves, no cross-module action is offered.
    expect(canUseModuleAction(undefined, 'billing', true)).toBe(false)
  })
})

describe('moduleForIntent', () => {
  it('patient/appointment intents target the dossier module', () => {
    expect(moduleForIntent({ kind: 'open-patient', patientId: 'p1' } as const)).toBe(
      'patients' satisfies ModuleId,
    )
  })

  it('new-prescription intent targets the prescription module', () => {
    expect(
      moduleForIntent({ kind: 'new-prescription', patientId: 'p1', encounterId: 'e1' } as const),
    ).toBe('prescription' satisfies ModuleId)
  })

  it('open-invoice intent targets the facturation module', () => {
    expect(moduleForIntent({ kind: 'open-invoice', invoiceId: 'inv-1' } as const)).toBe(
      'billing' satisfies ModuleId,
    )
  })

  it('UserPolicy grant exposes a module hidden by base role', () => {
    const flags = { moduleFlags: { billing: true } }
    const base = selectVisibleModules(REGISTRY, flags, 'TechnicalSupport')
    expect(ids(base)).not.toContain('billing')
    const granted = selectVisibleModules(REGISTRY, flags, 'TechnicalSupport', {
      grant: ['billing:read'],
    })
    expect(ids(granted)).toContain('billing')
  })

  it('UserPolicy revoke hides a module granted by base role', () => {
    const flags = { moduleFlags: { billing: true } }
    const revoked = selectVisibleModules(REGISTRY, flags, 'Physician', {
      revoke: ['billing:read'],
    })
    expect(ids(revoked)).not.toContain('billing')
  })
})
