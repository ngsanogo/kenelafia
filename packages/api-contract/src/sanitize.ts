import type { EntityKind } from './types.js'

/** Fields forbidden in synchronized User payloads (local credentials / local idle clock). */
export const USER_SYNC_FORBIDDEN_KEYS = ['passwordHash', 'lastSuccessfulLoginAt'] as const

/**
 * Per-kind fields that must not cross the wire. User credentials stay local;
 * `quantityOnHand` is derived — LWW would swallow concurrent dispenses.
 */
export const LOCAL_ONLY_SYNC_FIELDS: Partial<Record<EntityKind, readonly string[]>> = {
  User: USER_SYNC_FORBIDDEN_KEYS,
  StockItem: ['quantityOnHand'],
}

/**
 * Strip local-only fields from a payload before server storage / the wire.
 * Idempotent: no effect on kinds with nothing to strip.
 */
export function stripForbiddenSyncFields(
  entityType: EntityKind,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const keys = LOCAL_ONLY_SYNC_FIELDS[entityType]
  if (!keys) return payload
  const out = { ...payload }
  for (const key of keys) delete out[key]
  if (out.fieldMeta && typeof out.fieldMeta === 'object') {
    const fm = { ...(out.fieldMeta as Record<string, unknown>) }
    for (const key of keys) delete fm[key]
    out.fieldMeta = fm
  }
  return out
}

/** True if a User change attempts to send a credential (server rejection). */
export function userChangeContainsForbiddenCredential(change: {
  entityType: EntityKind
  patch: Record<string, unknown>
  changedFields: string[]
}): boolean {
  if (change.entityType !== 'User') return false
  for (const key of USER_SYNC_FORBIDDEN_KEYS) {
    if (key in change.patch) return true
    if (change.changedFields.includes(key)) return true
  }
  return false
}
