import {
  ENTITY_CLEAR_KEYS,
  isSealedField,
  stripSealedCleartext,
  type EntityKind,
  type EntityPayload,
} from '@kenelafia/api-contract'
import { openRecord, sealRecord, type SealedBlob } from '@/core/keyvault'
import { dropSealedClearKeys } from '@/repo/repository.patch'
import { ENTITY_SECURITY } from '@/repo/sealOptions'

/** Does this kind have fields that must be sealed on this workstation's disk? */
export function isSealedKind(kind: EntityKind): boolean {
  return ENTITY_SECURITY[kind].seal != null
}

/**
 * Seals a record the server merged, before it is stored (ADR 0007). Runs outside any Dexie
 * transaction, like all crypto.
 *
 * The server adds its envelope only when its own copy is incomplete: what it merged wins, and the
 * envelope fills the gaps. A record whose content this role may not read has no protected field: it
 * is stored as it came, never sealed as if it were whole.
 */
export async function sealMergedRecord(
  kind: EntityKind,
  record: EntityPayload,
  dek: CryptoKey,
): Promise<EntityPayload> {
  if (!isSealedKind(kind)) return record
  const merged = Object.fromEntries(
    Object.entries(record).filter(([field, value]) => isSealedField(kind, field) && value !== undefined),
  )
  let envelope: Record<string, unknown>
  try {
    envelope = await openEnvelope(kind, record, dek)
  } catch {
    // Damaged, or sealed under another key. Stored as it came, so that reading this one record
    // fails, as it already did, rather than every pull of its kind.
    return stripSealedCleartext(kind, record) as EntityPayload
  }
  const fields = { ...envelope, ...merged }
  if (Object.keys(fields).length === 0) return record
  const enc = await sealRecord(dek, kind, record.id, fields)
  return stripSealedCleartext(kind, { ...record, enc }) as EntityPayload
}

async function openEnvelope(
  kind: EntityKind,
  record: EntityPayload,
  dek: CryptoKey,
): Promise<Record<string, unknown>> {
  if (record.enc == null) return {}
  const fields = await openRecord<Record<string, unknown>>(
    dek,
    kind,
    record.id,
    record.enc as SealedBlob,
  )
  dropSealedClearKeys(fields, new Set(ENTITY_CLEAR_KEYS[kind]))
  return fields
}
