import type { KenelafiaDB } from '@/repo/db/schema'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import type { User } from '@kenelafia/domain/entities'
import type { Permission, PermissionOverrides } from '@kenelafia/api-contract'

/** Ambient write context (authenticated session). */
export interface WriteContext {
  siteId: string
  deviceId: string
  userId: string
  /** Actor role — supports authorization guards (RBAC) on sensitive mutations. */
  role: User['role']
  /**
   * The signed-in person's display name, frozen into the seals and authorship of the documents
   * they issue. Carried here because reading account rows needs `admin:users`, which a clinician
   * does not hold — and a clinician must be able to sign their own prescription.
   */
  userName?: string
  /** Per-user grant/revoke overrides (UserPolicy), applied to RBAC guards. */
  permissionOverrides?: Partial<PermissionOverrides> | null
}

/** Optimistic write options. */
export interface WriteOptions {
  /** If provided and ≠ current version ⇒ StaleWriteError (stale edit detection). */
  expectedVersion?: number
}

/** Phases observable by the crash-test bench (never used in production). */
export type WritePhase = 'begin' | 'after-hlc' | 'after-entity' | 'after-changelog' | 'before-readback'

/**
 * Domain write guard (fail-closed), run BEFORE seal / transaction so a refused write never touches
 * disk or the journal.
 */
export interface WriteAssertContext<T extends SyncMeta> {
  op: 'create' | 'update'
  id: string
  /** Domain fields about to be persisted (create: draft+derive; update: prev∪patch+derive). */
  next: Partial<T> & { id: string }
  /** Previous hydrated entity on update. */
  prev?: T
  /** Keys present in the caller patch after strip (update only). */
  patchKeys?: ReadonlySet<string>
  /** Load another active entity of the same kind (hydrated). */
  get: (id: string) => Promise<T | undefined>
  /** Load including soft-deleted / merge tombstones (hydrated). */
  getIncludingDeleted: (id: string) => Promise<T | undefined>
}

export interface RepositoryOptions<T extends SyncMeta> {
  /** Recomputes derived fields (e.g. Patient normalization). Single source of their calculation. */
  derive?: (full: Partial<T>) => Partial<T>
  /** Patch keys that trigger derived-field recalculation on update. */
  deriveTriggers?: readonly string[]
  /** Allocates transactional fields (e.g. readableId via counter). Runs inside the tx. */
  allocate?: (db: KenelafiaDB, draft: Partial<T>, ctx: WriteContext) => Promise<Partial<T>>
  /**
   * Fields produced by derive/allocate: caller must never write them manually. Stripped from every
   * update patch at runtime, in addition to type-level exclusion.
   */
  managedKeys?: readonly string[]
  /**
   * Sensitive fields (e.g. `passwordHash`) excluded from the journal patch, so they never leave
   * the workstation via the sync outbox.
   */
  redactKeys?: readonly string[]
  /**
   * Fail-closed domain invariant checked before seal/tx. Throw a typed domain error to refuse.
   * Runs outside the write transaction (may read other rows via `get` / `getIncludingDeleted`).
   * Used for cross-record rules the pure `derive` hook cannot see (e.g. mother-link plausibility).
   */
  assertWrite?: (ctx: WriteAssertContext<T>) => void | Promise<void>
  /** Fault injection point (crash-test): throws to prove rollback. */
  faultHook?: (phase: WritePhase) => void
  /**
   * Test probe (never in production) run inside the tx just before read-back: allows corrupting
   * written state to prove assertReadBack detects divergence and aborts.
   */
  beforeReadBack?: (db: KenelafiaDB, id: string) => void | Promise<void>
  /**
   * Append-only entity (clinical): forbids in-place `update()`. A correction must create a new
   * version that supersedes the old (voided). `softDelete` (void) remains allowed.
   */
  appendOnly?: boolean
  /**
   * Encryption at rest. If present, every write seals nominal, clinical and derived fields into
   * the `enc` envelope (AES-GCM, AAD `${kind}:${id}`) before the transaction. `clearKeys` lists
   * fields that stay cleartext besides SyncMeta scaffolding — typically `readableId` and foreign
   * keys.
   *
   * Fail-closed: with no session DEK, writes throw `SealingRequiredError` unless
   * `allowCleartextWrites` is explicitly true (benches only).
   */
  seal?: { clearKeys?: readonly string[] }
  /**
   * Opt-in cleartext writes while `seal` is configured. Default false (fail-closed).
   * Only for the durability bench and suites that deliberately exercise the cleartext path.
   */
  allowCleartextWrites?: boolean
  /** RBAC permission required for get/listActive when a ReadGuard is active. */
  readPermission?: Permission
}

/**
 * Creation draft: entered business fields, without bookkeeping. `Optional` lists fields the
 * repository computes itself (derived, readableId) that the caller may omit.
 */
export type Draft<T extends SyncMeta, Optional extends keyof T = never> = Omit<
  T,
  keyof SyncMeta | Optional
> &
  Partial<Pick<T, Optional & keyof T>> & { id?: string }

/**
 * Update patch: subset of only freely modifiable business fields. Bookkeeping and managed fields
 * (`Optional`: derived + readableId) are excluded — they can come only from derive()/allocate(),
 * never a direct write.
 */
export type Patch<T extends SyncMeta, Optional extends keyof T = never> = Partial<
  Omit<T, keyof SyncMeta | Optional>
>
