import { canWithOverrides, type Permission } from '@kenelafia/api-contract'
import type { WriteContext } from '@/repo/repository'

/**
 * What the demo bench may play: the role of whoever loads it, less what the facility's modules
 * leave out (`seedDemoData` puts those in the context). The server parks a change whose module is
 * off, so the bench must not write one.
 */
export function demoMay(ctx: WriteContext, permission: Permission): boolean {
  return canWithOverrides(ctx.role, ctx.permissionOverrides, permission)
}
