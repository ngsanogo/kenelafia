import {
  resolveModuleFlags,
  type ModuleFlagContext,
  type ModuleId,
  type TabModuleId,
  canWithOverrides,
  type PermissionOverrides,
  type Role,
} from '@kenelafia/api-contract'
import type { ModuleUi, ModuleIntent } from './contract'

/**
 * VISIBLE tabs/screens = wired (registry) ∩ enabled (feature flags) ∩ authorized (RBAC).
 * Registry order is preserved (= tab order).
 *
 * A pure, injectable function (registry is a parameter): the same result feeds the tab bar and the
 * active screen selection in Workspace, so proving a module disappears here proves its tab and
 * screen both disappear. Testable in node without React (registry fixture has a stand-in for the
 * screen only).
 */
export function selectVisibleModules(
  registry: readonly ModuleUi[],
  ctx: ModuleFlagContext,
  role: Role,
  permissionOverrides?: Partial<PermissionOverrides> | null,
): ModuleUi[] {
  const flags = resolveModuleFlags(ctx)
  return registry.filter(
    (m) => flags[m.id] && (!m.requires || canWithOverrides(role, permissionOverrides, m.requires)),
  )
}

/**
 * Gate for a module ACTION surfaced INSIDE another module's screen — e.g. bill-a-consultation in the
 * encounter form. A whole module screen is gated once by {@link selectVisibleModules}; a
 * cross-module action is NOT, so it must re-check BOTH gates at its own call site: the module is
 * enabled for this site AND the actor holds the acting permission. RBAC and module activation are
 * orthogonal — both must hold, neither alone. An undefined `ctx` (the site
 * singleton is still loading) is fail-closed.
 *
 * `hasPermission` is passed in rather than a `session`, so this stays a pure, React-free predicate:
 * the caller supplies `sessionCan(session, '<perm>')`.
 */
export function canUseModuleAction(
  ctx: ModuleFlagContext | undefined,
  id: ModuleId,
  hasPermission: boolean,
): boolean {
  return ctx != null && resolveModuleFlags(ctx)[id] === true && hasPermission
}

/**
 * Target module for a cross-cutting intent (deep-link). SINGLE extension point for future deep links:
 * adding an intent = adding a case here (exhaustive `switch` forces not forgetting it).
 */
export function moduleForIntent(intent: ModuleIntent): TabModuleId {
  switch (intent.kind) {
    case 'open-patient':
    case 'start-appointment':
      return 'patients'
    case 'new-prescription':
      return 'prescription'
    case 'open-invoice':
      return 'billing'
  }
}
