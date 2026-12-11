// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { MODULE_REGISTRY } from './registry'
import { selectVisibleModules } from './select'
import { MODULE_IDS, isModuleId } from '@kenelafia/api-contract'

/**
 * CONSISTENCY between the catalogue (activation) and the registry (presentation). jsdom is required
 * because importing the registry pulls in the React screens. Guard-rail: catches a wired module left
 * out, a phantom id, or a `planned` module exposed by mistake. (ISOLATION by flag/RBAC is tested
 * separately, under node, in `select.test.ts`.)
 */
describe('module registry ↔ catalogue', () => {
  it('every registry entry references a known module', () => {
    for (const entry of MODULE_REGISTRY) {
      expect(isModuleId(entry.id), `unknown module: ${entry.id}`).toBe(true)
    }
  })

  it('registry ids are unique', () => {
    const ids = MODULE_REGISTRY.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every module but the chart and the patient account, which have no tab, has a registry entry', () => {
    const wired = MODULE_REGISTRY.map((m): string => m.id).sort()
    const tabbed = MODULE_IDS.filter((id) => id !== 'record' && id !== 'portal').sort()
    expect(wired).toEqual(tabbed)
  })

  it('the core "patients" module has an entry (always present in the workspace)', () => {
    expect(MODULE_REGISTRY.some((m) => m.id === 'patients')).toBe(true)
  })

  it('every registry screen is LAZY (React.lazy) — regression guard for the 2.9 code-splitting', () => {
    // A frugal initial bundle (the low-bandwidth constraint) rests on every screen being loaded on
    // demand. Since the contract also accepts a static component, an
    // accidental return to `import { X }` would pass typecheck/lint/build without error: we lock it here.
    // `Symbol.for('react.lazy')` is the public, stable marker of a component produced by `React.lazy`;
    // a static component is a plain function with no `$$typeof` → the assertion fails loudly.
    for (const entry of MODULE_REGISTRY) {
      const marker = (entry.Screen as { $$typeof?: symbol }).$$typeof
      expect(marker, `non-lazy screen in registry: ${entry.id}`).toBe(Symbol.for('react.lazy'))
    }
  })
})

/**
 * Tabs actually displayed with the REAL registry (end-to-end: catalogue + RBAC + registry).
 * Direct proof of the "navigation conditioned by module" deliverable: this is what the Workspace renders.
 */
describe('visible tabs (real registry)', () => {
  const ids = (role: 'Physician' | 'ItAdmin', overrides = {}) =>
    selectVisibleModules(MODULE_REGISTRY, { moduleFlags: overrides }, role).map((m) => m.id)

  it('by default: the consultation in the order it happens (optional modules off)', () => {
    expect(ids('ItAdmin')).toEqual(['agenda', 'patients', 'prescription', 'reports', 'billing'])
  })

  it('Statistiques/Recherche entitled: the tabs, in registry order', () => {
    expect(ids('ItAdmin', { analytics: true, research: true })).toEqual([
      'agenda',
      'patients',
      'prescription',
      'reports',
      'billing',
      'analytics',
      'research',
    ])
  })

  it('a physician never sees Recherche, even with the module enabled (research:read guard)', () => {
    expect(ids('Physician', { research: true })).not.toContain('research')
  })
})
