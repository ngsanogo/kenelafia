/**
 * SyncMeta — audit + sync metadata carried by EVERY entity, stamped on first write (these fields are
 * IRRECOVERABLE afterward). Decision: a single canonical entity schema consumed by all modules.
 *
 * `SCHEMA_VERSION` is the inter-workstation refuse gate: it MUST be incremented on any incompatible
 * entity shape change. An older build pulling a newer stamp refuses the record rather than reading
 * a renamed field as a silent deletion (fail-closed).
 */

import type { SealedBlob } from '@kenelafia/core/keyvault'

export const SCHEMA_VERSION = 2

/**
 * Can THIS workstation read a record stamped with `value`?
 *
 * The break is not at the server, whose `payload` is an opaque JSONB column that relays any shape
 * without complaint. It is between two workstations running different versions of the application:
 * an older one pulls a newer-shaped entity, Dexie accepts it as-is, and a renamed field reads to it
 * as a DELETION — silently, and then it pushes that loss back. So a version we do not know how to
 * read is REFUSED rather than accepted with its fields quietly dropped (fail-closed).
 *
 * An ABSENT version is readable. The field has been stamped on every write since the initial commit,
 * so its absence means an older shape — the compatible direction — never a future one. Anything else
 * that is present but unreadable as a version (null, a string, NaN) is refused: our own server never
 * emits one, so it is malformed, and guessing at malformed input is the exact failure this check
 * exists to stop.
 */
export function isReadableSchemaVersion(value: unknown): boolean {
  if (value === undefined) return true
  return typeof value === 'number' && Number.isFinite(value) && value <= SCHEMA_VERSION
}

/**
 * Bookkeeping keys carried by SyncMeta — SINGLE SOURCE. Never supplied or modified manually by the
 * caller; managed by the repository. Consumed by the repository (protected patch) and the durability
 * bench (business field vs bookkeeping distinction).
 */
export const SYNC_META_KEYS = [
  'id',
  'kind',
  'siteId',
  'originDeviceId',
  'version',
  'createdAt',
  'createdBy',
  'createdDevice',
  'updatedAt',
  'updatedBy',
  'updatedDevice',
  'updatedAtHlc',
  'deletedAt',
  'deletedBy',
  'deleteReason',
  'del',
  'schemaVersion',
  'fieldMeta',
  'enc',
] as const

/**
 * Re-export from the SINGLE SOURCE OF TRUTH `@kenelafia/api-contract`. The type lived here AND in the
 * contract, with a comment asking that "both unions stay IDENTICAL" — a manually maintained invariant
 * across 22 members, between client and server, on health data. Same pattern as `ROLE_PERMISSIONS` in `@kenelafia/api-contract` for RBAC:
 * no caller changes.
 */
import type { EntityKind } from '@kenelafia/api-contract'

export type { EntityKind }

export interface FieldMeta {
  hlc: string
  deviceId: string
}

export interface SyncMeta {
  id: string // UUID v4, stable for life (= FHIR logical resource id)
  kind: EntityKind
  siteId: string // owning site (readable ID scope + sync boundary)
  originDeviceId: string // creating workstation (LWW tie-break)

  version: number // monotonic integer → FHIR meta.versionId + ETag
  createdAt: string // ISO UTC (wall clock)
  createdBy: string // authorId (caregiver)
  createdDevice: string
  updatedAt: string // ISO UTC → FHIR meta.lastUpdated
  updatedBy: string
  updatedDevice: string
  updatedAtHlc: string // HLC "millis:counter:deviceId" → sort/tie-break AUTHORITY

  deletedAt: string | null // tombstone (soft delete); null = active
  deletedBy?: string
  deleteReason?: string

  /**
   * Indexable MIRROR of (deletedAt != null). IndexedDB indexes NEITHER null NOR boolean;
   * we keep `deletedAt` as source of truth (tombstone/FHIR) and `del` as the index.
   * Maintained in lockstep by the repository — never written manually.
   */
  del: 0 | 1

  schemaVersion: number // schema version of THIS record (progressive rollout)

  /** Per-field LWW (mutable demography): HLC of last write per field. */
  fieldMeta?: Record<string, FieldMeta>

  /**
   * At-rest encryption ENVELOPE. When present, identifying + clinical + derived fields live
   * ENCRYPTED here (AES-GCM, AAD = `${kind}:${id}`) and are ABSENT from row cleartext; only the
   * non-identifying skeleton stays clear (id, kind, readableId, foreign keys, del, version, HLC
   * timestamps). Absent = CLEAR row (unencrypted workstation or migration window). Never written
   * manually (bookkeeping key): set ONLY by the repository's write sealing and REMOVED transparently
   * by read hydration (repository decrypts and returns a full entity).
   */
  enc?: SealedBlob
}
