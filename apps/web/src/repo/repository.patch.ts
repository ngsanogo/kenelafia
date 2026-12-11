import { SYNC_META_KEYS } from '@kenelafia/domain/syncMeta'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'

/** SyncMeta bookkeeping keys (single source) — never supplied or modified by caller. */
export const BOOKKEEPING_KEYS = new Set<string>(SYNC_META_KEYS)

/**
 * Strips sensitive fields (e.g. `passwordHash`) from the journal patch — top-level value and its
 * mirror key in `fieldMeta` — so no credential trace leaves via sync.
 */
export function redactJournalPatch(
  patch: Record<string, unknown>,
  redactKeys: readonly string[] | undefined,
): Record<string, unknown> {
  if (!redactKeys?.length) return patch
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) if (!redactKeys.includes(k)) out[k] = v
  if (out.fieldMeta && typeof out.fieldMeta === 'object') {
    const fm = { ...(out.fieldMeta as Record<string, unknown>) }
    for (const k of redactKeys) delete fm[k]
    out.fieldMeta = fm
  }
  return out
}

/** Strips sensitive fields from `changedFields` (does not expose secret name either). */
export function redactChangedFields(
  fields: string[],
  redactKeys: readonly string[] | undefined,
): string[] {
  if (!redactKeys?.length) return fields
  return fields.filter((f) => !redactKeys.includes(f))
}

/** Strips protected keys (bookkeeping ∪ managed fields) and undefined values from patch. */
export function stripProtectedPatch(
  patch: Record<string, unknown>,
  protectedKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (!protectedKeys.has(k) && v !== undefined) out[k] = v
  }
  return out
}

/**
 * Payload to seal: all entity fields except scaffolding that stays cleartext at rest (SyncMeta
 * bookkeeping + `enc` + entity clear keys: `readableId`, FK…). `undefined` values omitted for
 * stable canonical serialization.
 */
export function buildSealPayload(
  fields: Record<string, unknown>,
  sealClearKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) {
    if (!sealClearKeys.has(k) && v !== undefined) out[k] = v
  }
  return out
}

/**
 * Persisted row shape: when sealed, only SyncMeta + `clearKeys` + `enc` are stored.
 */
export function materializeStoredRecord<T extends SyncMeta>(
  domain: Record<string, unknown>,
  meta: SyncMeta & { enc?: T['enc'] },
  sealClearKeys: ReadonlySet<string>,
): T {
  if (meta.enc == null) return { ...domain, ...meta } as T
  const stored: Record<string, unknown> = { ...meta }
  for (const [k, v] of Object.entries(domain)) {
    if (sealClearKeys.has(k) && v !== undefined) stored[k] = v
  }
  return stored as T
}

/**
 * A clearKey inside the envelope is a forgery vector, never honest data: `buildSealPayload`
 * EXCLUDES clearKeys from every seal this product writes, and clearKeys (status,
 * reportSignature, coSignedBy…) are exactly the fields the server polices per role. Letting
 * `enc` override them would hand a DEK-holding insider a way to display — or, worse, PERSIST — a
 * privileged state the server refused, so the policed cleartext row always wins for clearKeys.
 *
 * ⛔ Applied on BOTH envelope-open paths, not just read: `hydrate` (display) and
 * `domainFieldsFromStored` (the re-seal input on `updateSealed`). If only the read path stripped,
 * the next legitimate edit of any other field would open the envelope unfiltered, and
 * `materializeStoredRecord` would copy the smuggled clearKey into the cleartext row for good —
 * laundering the forgery past the guard it is meant to enforce (⛔ §7).
 */
export function dropSealedClearKeys(
  fields: Record<string, unknown>,
  sealClearKeys: ReadonlySet<string>,
): void {
  for (const key of sealClearKeys) {
    if (key in fields) delete fields[key]
  }
}

/**
 * True if patch (or derivation it triggers) modifies at least one sealed field → must re-seal
 * (`updateSealed` path, pre-tx crypto). Patch touching only cleartext fields (e.g. `mergedInto` on
 * merge) takes the unchanged plain path — no async crypto.
 */
export function patchTouchesSealable(
  patchKeys: string[],
  sealClearKeys: ReadonlySet<string>,
  deriveTriggers: readonly string[] | undefined,
): boolean {
  const triggers = deriveTriggers ?? []
  return patchKeys.some((k) => !sealClearKeys.has(k) || triggers.includes(k))
}

export function shouldTriggerDerive(
  patchKeys: string[],
  deriveTriggers: readonly string[] | undefined,
): boolean {
  if (!deriveTriggers) return true // no declared triggers ⇒ always recalculate
  return patchKeys.some((k) => deriveTriggers.includes(k))
}
