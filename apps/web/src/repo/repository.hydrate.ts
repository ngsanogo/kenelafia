import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import { openRecord } from '@/core/keyvault'
import { canWithOverrides } from '@kenelafia/api-contract'
import { projectPatientForAccess } from '@kenelafia/domain/patientPartition'
import type { KeyProvider } from './keyProvider'
import type { ReadGuard } from '@/auth/readGuard'
import { BOOKKEEPING_KEYS, dropSealedClearKeys } from './repository.patch'

/**
 * Simultaneous decryptions in {@link hydrateRowsBounded}. Matches the cap `patientIndex` chose
 * for the same reason: an unbounded `Promise.all` over a few thousand sealed rows fires that many
 * AES-GCM operations at once and freezes the main thread on the low-end tablets this product targets.
 */
const HYDRATE_CONCURRENCY = 8

/**
 * Transparent decryption on read. Without an `enc` envelope, returns the entity as-is (cleartext
 * rows, or an entity that already went through step 3). With `enc`, opens the blob under the
 * session DEK (AAD `${kind}:${id}`, anti row-swap) and merges decrypted fields over cleartext,
 * `enc` removed. No DEK available throws `SealedRecordLockedError` — never a silent partial
 * cleartext.
 *
 * Two things to get right everywhere a sealed field is consumed:
 *  1. Select on the cleartext index, then hydrate through the repository — a direct table read
 *     bypasses this path and returns `undefined` for any sealed field, silently. A direct read of
 *     a cleartext field (e.g. `status`/`scheduledStart` in `worklist.ts`) stays correct.
 *  2. Never call a hydrating read inside a Dexie rw transaction: `await crypto.subtle.decrypt`
 *     yields to the event loop and would auto-commit the transaction. Decrypt outside the tx; an
 *     invariant check that only needs a cleartext field (e.g. `hasOngoingPregnancy()`, which reads
 *     `status`) stays safe inside one.
 */
export async function hydrateSealedEntity<T extends SyncMeta>(
  entity: T,
  kind: T['kind'],
  keyProvider: KeyProvider | undefined,
  sealClearKeys: ReadonlySet<string>,
): Promise<T> {
  if (entity.enc == null) return entity
  const dek = keyProvider?.getDek()
  if (!dek) throw new SealedRecordLockedError(kind, entity.id)
  const fields = await openRecord<Partial<T>>(dek, kind, entity.id, entity.enc)
  dropSealedClearKeys(fields, sealClearKeys)
  const { enc: _enc, ...clear } = entity
  return { ...clear, ...fields } as T
}

/**
 * Domain fields from a stored row (decrypts when sealed). Used before re-sealing on update.
 */
export async function domainFieldsFromStoredRow<T extends SyncMeta>(
  stored: T,
  kind: T['kind'],
  sealDek: CryptoKey | undefined,
  sealClearKeys: ReadonlySet<string>,
): Promise<Record<string, unknown>> {
  if (stored.enc == null) {
    const domain: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(stored)) {
      if (!BOOKKEEPING_KEYS.has(k) && v !== undefined) domain[k] = v
    }
    return domain
  }
  if (!sealDek) throw new SealedRecordLockedError(kind, stored.id)
  const fields = await openRecord<Record<string, unknown>>(sealDek, kind, stored.id, stored.enc)
  // Same forgery refusal as `hydrate`: a clearKey smuggled inside `enc` must not be lifted back
  // into the cleartext row when this record is re-sealed on the next edit (⛔ §7 — see
  // `dropSealedClearKeys`). The authoritative clearKey value rides in `meta`/`current`.
  dropSealedClearKeys(fields, sealClearKeys)
  return fields
}

/**
 * Session-scoped Patient projection. Private `hydrate` stays full so re-seal /
 * assertWrite still see the stored domain; outward reads drop what the role must not see — and
 * drop `enc` on partial access so a prior full-access sync on the same station cannot bypass
 * the projection via decrypt.
 */
export function projectEntityForReader<T extends SyncMeta>(
  entity: T,
  kind: T['kind'],
  readGuard: ReadGuard | undefined,
): T {
  if (kind !== 'Patient') return entity
  const scope = readGuard?.current()
  if (scope?.kind !== 'session') return entity
  const overrides = scope.ctx.permissionOverrides
  const access = {
    identity: canWithOverrides(scope.ctx.role, overrides, 'patient:read'),
    clinical: canWithOverrides(scope.ctx.role, overrides, 'clinical:read'),
  }
  if (access.identity && access.clinical) return entity
  return projectPatientForAccess(entity as unknown as Record<string, unknown>, access) as T
}

/**
 * Strips the `enc` envelope from a mutation-returned entity → consumer gets a clean domain entity
 * (never ciphertext), like on read. No decryption needed: the cleartext is already on the written
 * entity, this just removes the envelope.
 */
export function stripEncEnvelope<T extends SyncMeta>(entity: T): T {
  if (entity.enc == null) return entity
  const { enc: _enc, ...clear } = entity
  return clear as T
}

/**
 * Decrypts rows the caller already has, without a second IndexedDB read per row. Concurrency is
 * bounded: `Promise.all` over a few thousand rows would fire that many AES-GCM operations at once
 * and block the main thread on the low-end tablets this product targets.
 */
export async function hydrateRowsBounded<T>(
  rows: readonly T[],
  hydrateOne: (row: T) => Promise<T>,
): Promise<T[]> {
  const out: T[] = new Array<T>(rows.length)
  const workers = Math.min(HYDRATE_CONCURRENCY, rows.length)
  let next = 0
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let i = next++; i < rows.length; i = next++) {
        out[i] = await hydrateOne(rows[i])
      }
    }),
  )
  return out
}
