import type { Table } from 'dexie'
import type { KenelafiaDB } from '@/repo/db/schema'
import { ENTITY_TABLE, type EntityTableName } from '@/repo/db/schema'
import type { FieldMeta, SyncMeta } from '@kenelafia/domain/syncMeta'
import { SCHEMA_VERSION, SYNC_META_KEYS } from '@kenelafia/domain/syncMeta'
import { newUuid } from '@/core/ids'
import { nowIso } from '@/core/clock'
import {
  EntityNotFoundError,
  SealedRecordLockedError,
  SealingRequiredError,
  StaleWriteError,
} from '@kenelafia/domain/errors'
import { sealRecord } from '@/core/keyvault'
import type { KeyProvider } from './keyProvider'
import type { ReadGuard } from '@/auth/readGuard'
import {
  ENTITY_WRITE_PERMISSION,
  assertPermissionForContext,
  type WriteOp,
} from '@kenelafia/api-contract'
import { buildFieldMeta } from './repository.fieldMeta'
import type {
  Draft,
  Patch,
  RepositoryOptions,
  WriteAssertContext,
  WriteContext,
  WriteOptions,
  WritePhase,
} from './repository.types'
import {
  BOOKKEEPING_KEYS,
  buildSealPayload as buildSealPayloadFields,
  materializeStoredRecord as materializeSealedStoredRecord,
  patchTouchesSealable as patchTouchesSealableFields,
  shouldTriggerDerive,
  stripProtectedPatch,
} from './repository.patch'
import {
  advancePersistedHlc,
  appendEntityChangeLog,
  assertEntityReadBack,
  scheduleChangeLogSeal,
} from './repository.journal'
import {
  domainFieldsFromStoredRow,
  hydrateRowsBounded,
  hydrateSealedEntity,
  projectEntityForReader,
  stripEncEnvelope,
} from './repository.hydrate'
import { assertRepositoryReadAllowed } from './repository.readGuard'

// Public surface stays on this module so existing `from './repository'` imports need no changes.
export type {
  Draft,
  Patch,
  RepositoryOptions,
  WriteAssertContext,
  WriteContext,
  WriteOptions,
  WritePhase,
}

/**
 * Atomic repository: every mutation (create/update/softDelete) runs inside one rw transaction that
 * (1) advances the persisted HLC, (2) writes entity state, (3) appends a journal entry in the same
 * transaction (so state never exists without its journal entry or vice versa), and (4) re-reads
 * what it just wrote as a self-consistency check.
 *
 * Power-cut safety relies on IndexedDB transaction atomicity (a cut leaves only a complete
 * "before" or "after") plus the state⇔journal⇔HLC invariant above. The conflict-resolution policy
 * that consumes the journal is field-wise LWW in `packages/api-contract/src/merge.ts`.
 *
 * Encryption at rest: reads go through `hydrate`, which decrypts a row's `enc` envelope with the
 * session DEK and returns it complete, `enc` stripped; an unencrypted row passes through unchanged.
 * Sealing on write is computed before the transaction, so crypto never runs inside it.
 */

// Version re-check for a sealed write: sealing (async crypto) runs outside the transaction, so a
// concurrent writer can advance the version meanwhile; restart on fresh state up to this bound
// (contention is near-zero offline), then throw a clean StaleWriteError.
const MAX_SEAL_ATTEMPTS = 3

/** `kind` discriminant bound to entity type → forbids pairing T with wrong kind. */
type KindOf<T extends SyncMeta> = T['kind']
export class Repository<T extends SyncMeta, Optional extends keyof T = never> {
  private readonly tableName: EntityTableName
  /** Keys never accepted in an update patch (bookkeeping ∪ managed fields). */
  private readonly protectedKeys: ReadonlySet<string>
  /** Fields that stay cleartext at rest (outside `enc` envelope): SyncMeta scaffolding ∪ entity clear keys. */
  private readonly sealClearKeys: ReadonlySet<string>

  constructor(
    private readonly db: KenelafiaDB,
    private readonly kind: KindOf<T>,
    private readonly options: RepositoryOptions<T> = {},
    /**
     * Session DEK source (encryption at rest). Optional: without it, or until any row is
     * sealed, reads pass unchanged. Reading a sealed row without a DEK throws
     * `SealedRecordLockedError` — never silent partial cleartext.
     */
    private readonly keyProvider?: KeyProvider,
    private readonly readGuard?: ReadGuard,
  ) {
    this.tableName = ENTITY_TABLE[kind]
    this.protectedKeys = new Set<string>([...BOOKKEEPING_KEYS, ...(options.managedKeys ?? [])])
    this.sealClearKeys = new Set<string>([...SYNC_META_KEYS, ...(options.seal?.clearKeys ?? [])])
  }

  private get table(): Table<T, string> {
    return this.db.table(this.tableName)
  }

  /** Stores locked by the write transaction (safe superset). */
  private writeScope(): string[] {
    const scope = [this.tableName, 'changeLog', 'singletons']
    if (this.options.allocate) scope.push('readableIdCounters')
    return scope
  }

  /** Advances persisted HLC inside the current transaction and returns sortable string form. */
  private advanceHlc(deviceId: string): Promise<string> {
    return advancePersistedHlc(this.db, deviceId)
  }

  /**
   * In-transaction self-consistency check: re-reads what was just written to verify it is readable
   * and consistent (version, changeId) before commit. Not the power-cut recovery mechanism
   * (IndexedDB atomicity handles that) — defense in depth against an intra-transaction write bug.
   */
  private assertReadBack(
    id: string,
    expectedVersion: number,
    seq: number,
    changeId: string,
  ): Promise<void> {
    return assertEntityReadBack(this.table, this.db.changeLog, id, expectedVersion, seq, changeId)
  }

  private appendChangeLog(
    op: WriteOp,
    id: string,
    version: number,
    baseVersion: number | null,
    hlc: string,
    wallClock: string,
    ctx: WriteContext,
    changedFields: string[],
    patch: Record<string, unknown>,
  ): Promise<{ seq: number; changeId: string }> {
    return appendEntityChangeLog(
      this.db,
      this.kind,
      op,
      id,
      version,
      baseVersion,
      hlc,
      wallClock,
      ctx,
      changedFields,
      patch,
      this.options.redactKeys,
    )
  }

  /** Strip cleartext patch after the write transaction (crypto must stay outside Dexie rw). */
  private sealChangeLogAfterWrite(
    ref: { seq: number; changeId: string; patch: Record<string, unknown> } | undefined,
  ): void {
    scheduleChangeLogSeal(this.db, this.keyProvider, ref)
  }

  private async finishWrite(
    entity: T,
    logRef?: { seq: number; changeId: string; patch: Record<string, unknown> },
  ): Promise<T> {
    this.sealChangeLogAfterWrite(logRef)
    return this.finalizeMutation(entity)
  }

  /** Strips protected keys (bookkeeping ∪ managed fields) and undefined values from patch. */
  private stripProtected(patch: Record<string, unknown>): Record<string, unknown> {
    return stripProtectedPatch(patch, this.protectedKeys)
  }

  /**
   * DEK to seal this write with — present only if the repo is configured to encrypt (`options.seal`)
   * and a session DEK is available. If sealing is configured but no DEK is available, the
   * `requireSealDekForWrite()` / create paths throw `SealingRequiredError` unless the caller passed
   * `allowCleartextWrites: true`.
   */
  private sealDek(): CryptoKey | undefined {
    return this.options.seal ? this.keyProvider?.getDek() : undefined
  }

  /**
   * The key a write outside this entity's table must seal with, under this entity's policy — for
   * the bytes an entity describes but does not hold (attachment blobs). Same fail-closed rule as
   * `create`/`update`: `undefined` only when this kind is not sealed or cleartext writes were
   * explicitly allowed; otherwise a missing session DEK throws `SealingRequiredError`.
   */
  writeSealKey(): CryptoKey | undefined {
    return this.requireSealDekForWrite()
  }

  /** Fail-closed seal key: throws when sealing is on, DEK missing, and cleartext is not explicitly allowed. */
  private requireSealDekForWrite(): CryptoKey | undefined {
    if (!this.options.seal) return undefined
    const dek = this.keyProvider?.getDek()
    if (dek) return dek
    if (this.options.allowCleartextWrites) return undefined
    throw new SealingRequiredError(this.kind)
  }

  /**
   * Payload to seal: all entity fields except scaffolding that stays cleartext at rest (SyncMeta
   * bookkeeping + `enc` + entity clear keys: `readableId`, FK…). `undefined` values omitted for
   * stable canonical serialization.
   */
  private buildSealPayload(fields: Record<string, unknown>): Record<string, unknown> {
    return buildSealPayloadFields(fields, this.sealClearKeys)
  }

  /**
   * Domain fields from a stored row (decrypts when sealed). Used before re-sealing on update.
   */
  private domainFieldsFromStored(stored: T): Promise<Record<string, unknown>> {
    return domainFieldsFromStoredRow(stored, this.kind, this.sealDek(), this.sealClearKeys)
  }

  /** Return domain entity after mutation; skip decrypt when session has no DEK (clear fields still valid). */
  private async finalizeMutation(entity: T): Promise<T> {
    if (entity.enc != null && !this.sealDek()) return this.projectForReader(this.stripEnc(entity))
    return this.hydrateForRead(entity)
  }

  /**
   * True if patch (or derivation it triggers) modifies at least one sealed field → must re-seal
   * (`updateSealed` path, pre-tx crypto). Patch touching only cleartext fields (e.g. `mergedInto` on
   * merge) takes the unchanged plain path — no async crypto.
   */
  private patchTouchesSealable(patchKeys: string[]): boolean {
    return patchTouchesSealableFields(patchKeys, this.sealClearKeys, this.options.deriveTriggers)
  }

  private assertReadAllowed(): void {
    assertRepositoryReadAllowed(this.kind, this.options.readPermission, this.readGuard)
  }

  /**
   * Persisted row shape: when sealed, only SyncMeta + `clearKeys` + `enc` are stored.
   */
  private materializeStoredRecord(
    domain: Record<string, unknown>,
    meta: SyncMeta & { enc?: T['enc'] },
  ): T {
    return materializeSealedStoredRecord(domain, meta, this.sealClearKeys)
  }

  /**
   * Write guard at the mandatory choke point, derived from `ENTITY_WRITE_PERMISSION` (the SSOT the
   * server already enforces on push, `apply.ts`). Every write path goes through it; service-level
   * guards remain on top to name business intent and refuse earlier, but are not a substitute for
   * this one.
   *
   * `null` in the table means no permission required, deliberately: `User` must stay writable
   * during bootstrap (a workstation's first account vouches for itself) and through self-service;
   * `DebugRecord` is a local probe.
   */
  private assertWritable(ctx: WriteContext): void {
    const permission = ENTITY_WRITE_PERMISSION[this.kind]
    if (permission) assertPermissionForContext(ctx, permission)
  }

  /** Fail-closed domain guard — before seal/tx so a refusal leaves no journal residue. */
  private async invokeAssertWrite(
    args: Omit<WriteAssertContext<T>, 'get' | 'getIncludingDeleted'>,
  ): Promise<void> {
    if (!this.options.assertWrite) return
    await this.options.assertWrite({
      ...args,
      get: (entityId) => this.get(entityId),
      getIncludingDeleted: (entityId) => this.getIncludingDeleted(entityId),
    })
  }

  /**
   * Previous row for {@link invokeAssertWrite}. Prefers a full hydrate; if the row is sealed and no
   * DEK is available (cleartext-only update path, e.g. `mergedInto`), returns clear keys only so a
   * guard that only inspects `patchKeys` can still no-op without throwing.
   */
  private async loadPrevForAssert(id: string): Promise<T> {
    const raw = await this.table.get(id)
    if (!raw || raw.deletedAt != null) throw new EntityNotFoundError(this.kind, id)
    try {
      return await this.hydrate(raw)
    } catch (err) {
      if (err instanceof SealedRecordLockedError) return this.stripEnc(raw)
      throw err
    }
  }

  async create(draft: Draft<T, Optional>, ctx: WriteContext): Promise<T> {
    this.assertWritable(ctx)
    const { id: draftId, ...rawFields } = draft as Draft<T, Optional> & Record<string, unknown>
    const id = draftId ?? newUuid()

    // Strip protected keys, then derive repopulates managed fields (SSOT). Computed outside the
    // transaction, since these are pure functions: a create nested in a parent tx (pregnancy,
    // observation…) adds no `await` before opening its own tx.
    const cleanFields = this.stripProtected(rawFields)
    const derived = this.options.derive?.(cleanFields as Partial<T>) ?? {}

    await this.invokeAssertWrite({
      op: 'create',
      id,
      next: { id, ...cleanFields, ...derived } as Partial<T> & { id: string },
    })

    // At-rest sealing happens before the transaction: async crypto must never run inside a Dexie tx.
    // Fail-closed when sealing is configured without a DEK (unless allowCleartextWrites).
    const dek = this.requireSealDekForWrite()
    const enc = dek
      ? await sealRecord(dek, this.kind, id, this.buildSealPayload({ ...cleanFields, ...derived }))
      : undefined

    const created = await this.db.transaction('rw', this.writeScope(), async () => {
      this.options.faultHook?.('begin')
      const hlc = await this.advanceHlc(ctx.deviceId)
      this.options.faultHook?.('after-hlc')
      const now = nowIso()

      // allocate (e.g. readableId via counter) stays in the tx: transactional allocation, zero
      // sequence gap even on power cut. Its fields are cleartext (unsealed) by design.
      const allocated = this.options.allocate
        ? await this.options.allocate(this.db, cleanFields as Partial<T>, ctx)
        : {}
      const domain = { ...cleanFields, ...derived, ...allocated }
      const changedFields = Object.keys(domain)

      const meta: SyncMeta = {
        id,
        kind: this.kind,
        siteId: ctx.siteId,
        originDeviceId: ctx.deviceId,
        version: 1,
        createdAt: now,
        createdBy: ctx.userId,
        createdDevice: ctx.deviceId,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        schemaVersion: SCHEMA_VERSION,
        fieldMeta: buildFieldMeta(changedFields, hlc, ctx.deviceId),
      }
      if (enc) meta.enc = enc
      const entity = this.materializeStoredRecord({ ...cleanFields, ...derived, ...allocated }, meta)

      await this.table.add(entity)
      this.options.faultHook?.('after-entity')

      // Journal vs wire:
      // - On disk inside this tx, the journal patch mirrors the sealed entity shape (clearKeys +
      //   SyncMeta + `enc`): nominative fields never hit IndexedDB in clear on create.
      // - The full payload (domain + meta) stays in memory as `logRef.patch` and is sealed into
      //   `encPatch` just after commit (`sealChangeLogAfterWrite`), since crypto cannot run inside
      //   the Dexie rw tx. `toWireChange` opens that sealed patch for the trusted processor.
      // - If a power cut lands between commit and seal, `resealJournals` expands a disk-safe
      //   create patch from `entity.enc` before sealing, so the wire still gets the full payload.
      const diskJournalPatch: Record<string, unknown> = { ...(entity as Record<string, unknown>) }
      const fullJournalPatch: Record<string, unknown> = { ...domain, ...meta }
      const { seq, changeId } = await this.appendChangeLog(
        'create',
        id,
        1,
        null,
        hlc,
        now,
        ctx,
        changedFields,
        // When sealing is on, persist the disk-safe shape; otherwise the full cleartext patch
        // (allowCleartextWrites, benches only).
        enc ? diskJournalPatch : fullJournalPatch,
      )
      this.options.faultHook?.('after-changelog')

      this.options.faultHook?.('before-readback')
      await this.options.beforeReadBack?.(this.db, id)
      await this.assertReadBack(id, 1, seq, changeId)
      return {
        entity,
        logRef: { seq, changeId, patch: fullJournalPatch },
      }
    })
    return this.finishWrite(created.entity, created.logRef)
  }

  async update(
    id: string,
    patch: Patch<T, Optional>,
    ctx: WriteContext,
    opts: WriteOptions = {},
  ): Promise<T> {
    this.assertWritable(ctx)
    if (this.options.appendOnly) {
      throw new Error(
        `${this.kind} is append-only: a correction creates a new version (supersedes), never in-place edit.`,
      )
    }
    // Patch modifying a sealed field requires re-sealing. Three cases (encrypted repo only):
    if (this.options.seal && this.patchTouchesSealable(Object.keys(this.stripProtected(patch)))) {
      const dek = this.sealDek()
      // (a) DEK present → sealed path (pre-tx re-seal + version re-check).
      if (dek) return this.updateSealed(id, patch, ctx, opts, dek)
      // (b) no DEK but row is already sealed → refuse: writing modified cleartext while leaving a
      // stale `enc` envelope would be a silent loss (get() is authoritative on enc).
      const current = await this.table.get(id)
      if (current?.enc != null) throw new SealedRecordLockedError(this.kind, id)
      // (c) no DEK and row not sealed → fail-closed unless a bench explicitly allows cleartext.
      if (!this.options.allowCleartextWrites) throw new SealingRequiredError(this.kind)
    }
    // Unchanged plain path: unencrypted repo, cleartext field patch (e.g. `mergedInto` on merge), or
    // bench allowCleartextWrites. No async crypto → remains nestable in parent transaction.
    return this.updatePlain(id, patch, ctx, opts)
  }

  /**
   * Cleartext update path (read + write in one tx). Used when the repo is not encrypted, no DEK is
   * available, or the patch touches only cleartext fields.
   */
  private async updatePlain(
    id: string,
    patch: Patch<T, Optional>,
    ctx: WriteContext,
    opts: WriteOptions,
  ): Promise<T> {
    const domainPatch = this.stripProtected(patch)
    if (this.options.assertWrite) {
      const prev = await this.loadPrevForAssert(id)
      let effective = { ...domainPatch }
      if (this.options.derive && this.triggersDerive(Object.keys(domainPatch))) {
        effective = { ...effective, ...this.options.derive({ ...prev, ...domainPatch }) }
      }
      await this.invokeAssertWrite({
        op: 'update',
        id,
        next: { ...prev, ...effective, id },
        prev,
        patchKeys: new Set(Object.keys(domainPatch)),
      })
    }

    const result = await this.db.transaction('rw', this.writeScope(), async () => {
      this.options.faultHook?.('begin')
      const current = await this.table.get(id)
      if (!current || current.deletedAt != null) throw new EntityNotFoundError(this.kind, id)
      if (opts.expectedVersion != null && current.version !== opts.expectedVersion) {
        throw new StaleWriteError(id, opts.expectedVersion, current.version)
      }

      let effective = { ...domainPatch }
      if (this.options.derive && this.triggersDerive(Object.keys(domainPatch))) {
        const merged = { ...current, ...domainPatch } as Partial<T>
        effective = { ...effective, ...this.options.derive(merged) }
      }
      const changedFields = Object.keys(effective)
      if (changedFields.length === 0) return { entity: current }

      const hlc = await this.advanceHlc(ctx.deviceId)
      this.options.faultHook?.('after-hlc')
      const now = nowIso()
      const nextVersion = current.version + 1
      const fieldMeta: Record<string, FieldMeta> = {
        ...current.fieldMeta,
        ...buildFieldMeta(changedFields, hlc, ctx.deviceId),
      }
      const next = {
        ...current,
        ...effective,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      } as T

      await this.table.put(next)
      this.options.faultHook?.('after-entity')

      const patchRecord: Record<string, unknown> = {
        ...effective,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      }
      const { seq, changeId } = await this.appendChangeLog(
        'update',
        id,
        nextVersion,
        current.version,
        hlc,
        now,
        ctx,
        changedFields,
        patchRecord,
      )
      this.options.faultHook?.('after-changelog')

      this.options.faultHook?.('before-readback')
      await this.options.beforeReadBack?.(this.db, id)
      await this.assertReadBack(id, nextVersion, seq, changeId)
      return { entity: next, logRef: { seq, changeId, patch: patchRecord } }
    })
    return this.finishWrite(result.entity, result.logRef)
  }

  /**
   * Sealed update: new `enc` (async crypto) computed outside the transaction from a snapshot, then
   * the tx re-checks the version has not moved under us (anti-TOCTOU) before writing. A concurrent
   * writer during computation triggers a restart on fresh state, bounded by `MAX_SEAL_ATTEMPTS`.
   */
  private async updateSealed(
    id: string,
    patch: Patch<T, Optional>,
    ctx: WriteContext,
    opts: WriteOptions,
    dek: CryptoKey,
  ): Promise<T> {
    const domainPatch = this.stripProtected(patch)
    for (let attempt = 0; attempt < MAX_SEAL_ATTEMPTS; attempt++) {
      const snap = await this.table.get(id)
      if (!snap || snap.deletedAt != null) throw new EntityNotFoundError(this.kind, id)
      if (opts.expectedVersion != null && snap.version !== opts.expectedVersion) {
        throw new StaleWriteError(id, opts.expectedVersion, snap.version)
      }

      const domain = await this.domainFieldsFromStored(snap)
      let effective = { ...domainPatch }
      if (this.options.derive && this.triggersDerive(Object.keys(domainPatch))) {
        effective = { ...effective, ...this.options.derive({ ...domain, ...domainPatch } as Partial<T>) }
      }
      const changedFields = Object.keys(effective)
      if (changedFields.length === 0) return snap

      const prev = await this.hydrate(snap)
      await this.invokeAssertWrite({
        op: 'update',
        id,
        next: { ...domain, ...effective, id } as Partial<T> & { id: string },
        prev,
        patchKeys: new Set(Object.keys(domainPatch)),
      })

      const baseVersion = snap.version
      const enc = await sealRecord(
        dek,
        this.kind,
        id,
        this.buildSealPayload({ ...domain, ...effective }),
      )

      const written = await this.db.transaction('rw', this.writeScope(), async () => {
        this.options.faultHook?.('begin')
        const current = await this.table.get(id)
        if (!current || current.deletedAt != null) throw new EntityNotFoundError(this.kind, id)
        if (current.version !== baseVersion) return null

        const hlc = await this.advanceHlc(ctx.deviceId)
        this.options.faultHook?.('after-hlc')
        const now = nowIso()
        const nextVersion = current.version + 1
        const fieldMeta: Record<string, FieldMeta> = {
          ...current.fieldMeta,
          ...buildFieldMeta(changedFields, hlc, ctx.deviceId),
        }
        const next = this.materializeStoredRecord(
          { ...domain, ...effective },
          {
            ...current,
            enc,
            version: nextVersion,
            updatedAt: now,
            updatedBy: ctx.userId,
            updatedDevice: ctx.deviceId,
            updatedAtHlc: hlc,
            fieldMeta,
          },
        )

        await this.table.put(next)
        this.options.faultHook?.('after-entity')

        // `enc` in the journal patch is already sealed; the cleartext patch is sealed post-tx.
        const patchRecord: Record<string, unknown> = {
          ...effective,
          enc,
          version: nextVersion,
          updatedAt: now,
          updatedBy: ctx.userId,
          updatedDevice: ctx.deviceId,
          updatedAtHlc: hlc,
          fieldMeta,
        }
        const { seq, changeId } = await this.appendChangeLog(
          'update',
          id,
          nextVersion,
          baseVersion,
          hlc,
          now,
          ctx,
          changedFields,
          patchRecord,
        )
        this.options.faultHook?.('after-changelog')

        this.options.faultHook?.('before-readback')
        await this.options.beforeReadBack?.(this.db, id)
        await this.assertReadBack(id, nextVersion, seq, changeId)
        return {
          entity: next,
          logRef: { seq, changeId, patch: patchRecord },
        }
      })

      if (written) return this.finishWrite(written.entity, written.logRef)
    }
    const latest = await this.table.get(id)
    throw new StaleWriteError(id, opts.expectedVersion ?? -1, latest?.version ?? -1)
  }

  async softDelete(id: string, reason: string, ctx: WriteContext, opts: WriteOptions = {}): Promise<T> {
    // Deleting is a write: an unguarded soft delete is worth exactly as much as an unguarded
    // modification, so it goes through the same write guard.
    this.assertWritable(ctx)
    // softDelete touches no sealed field: `current`'s `enc` envelope is preserved by spread
    // (tombstone stays decryptable), so there is no crypto and it nests in a parent tx.
    const result = await this.db.transaction('rw', this.writeScope(), async () => {
      this.options.faultHook?.('begin')
      const current = await this.table.get(id)
      if (!current) throw new EntityNotFoundError(this.kind, id)
      if (current.deletedAt != null) return { entity: current } // idempotent : re-suppression = no-op
      if (opts.expectedVersion != null && current.version !== opts.expectedVersion) {
        throw new StaleWriteError(id, opts.expectedVersion, current.version)
      }

      const hlc = await this.advanceHlc(ctx.deviceId)
      this.options.faultHook?.('after-hlc')
      const now = nowIso()
      const nextVersion = current.version + 1
      const fieldMeta: Record<string, FieldMeta> = {
        ...current.fieldMeta,
        ...buildFieldMeta(['deletedAt'], hlc, ctx.deviceId),
      }
      const next = {
        ...current,
        deletedAt: now,
        deletedBy: ctx.userId,
        deleteReason: reason,
        del: 1,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      } as T

      await this.table.put(next)
      this.options.faultHook?.('after-entity')

      const patchRecord: Record<string, unknown> = {
        deletedAt: now,
        deletedBy: ctx.userId,
        deleteReason: reason,
        del: 1,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      }
      const { seq, changeId } = await this.appendChangeLog(
        'delete',
        id,
        nextVersion,
        current.version,
        hlc,
        now,
        ctx,
        ['deletedAt'],
        patchRecord,
      )
      this.options.faultHook?.('after-changelog')

      this.options.faultHook?.('before-readback')
      await this.options.beforeReadBack?.(this.db, id)
      await this.assertReadBack(id, nextVersion, seq, changeId)
      return { entity: next, logRef: { seq, changeId, patch: patchRecord } }
    })
    return this.finishWrite(result.entity, result.logRef)
  }

  /**
   * Clear the tombstone: bring a soft-deleted entity back to active. The inverse of `softDelete`.
   * Emits an `op: 'update'` change touching only bookkeeping tombstone keys (`del`, `deletedAt`,
   * `deletedBy`, `deleteReason`), so it replicates as a field-aware LWW update — a concurrent delete
   * with a fresher HLC on `deletedAt` still wins (resurrection races resolve by HLC).
   * Touches no sealed field: `enc` is preserved by spread, no crypto, nestable in a parent tx.
   */
  async undelete(id: string, ctx: WriteContext, opts: WriteOptions = {}): Promise<T> {
    this.assertWritable(ctx)
    const result = await this.db.transaction('rw', this.writeScope(), async () => {
      this.options.faultHook?.('begin')
      const current = await this.table.get(id)
      if (!current) throw new EntityNotFoundError(this.kind, id)
      if (current.deletedAt == null) return { entity: current } // idempotent: already active = no-op
      if (opts.expectedVersion != null && current.version !== opts.expectedVersion) {
        throw new StaleWriteError(id, opts.expectedVersion, current.version)
      }

      const hlc = await this.advanceHlc(ctx.deviceId)
      this.options.faultHook?.('after-hlc')
      const now = nowIso()
      const nextVersion = current.version + 1
      const clearedFields = ['del', 'deletedAt', 'deletedBy', 'deleteReason']
      const fieldMeta: Record<string, FieldMeta> = {
        ...current.fieldMeta,
        ...buildFieldMeta(clearedFields, hlc, ctx.deviceId),
      }
      const next = {
        ...current,
        deletedAt: null,
        deletedBy: null,
        deleteReason: null,
        del: 0,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      } as T

      await this.table.put(next)
      this.options.faultHook?.('after-entity')

      const patchRecord: Record<string, unknown> = {
        deletedAt: null,
        deletedBy: null,
        deleteReason: null,
        del: 0,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      }
      const { seq, changeId } = await this.appendChangeLog(
        'update',
        id,
        nextVersion,
        current.version,
        hlc,
        now,
        ctx,
        clearedFields,
        patchRecord,
      )
      this.options.faultHook?.('after-changelog')

      this.options.faultHook?.('before-readback')
      await this.options.beforeReadBack?.(this.db, id)
      await this.assertReadBack(id, nextVersion, seq, changeId)
      return { entity: next, logRef: { seq, changeId, patch: patchRecord } }
    })
    return this.finishWrite(result.entity, result.logRef)
  }

  /**
   * Soft-delete while applying additional CLEAR-field patches in the SAME transaction.
   * Used by patient merge: set `mergedInto` + tombstone atomically (no half-linked state).
   * Only keys in `seal.clearKeys` ∪ SyncMeta bookkeeping may appear in `clearPatch`.
   */
  async softDeleteWithClearPatch(
    id: string,
    reason: string,
    clearPatch: Patch<T, Optional>,
    ctx: WriteContext,
    opts: WriteOptions = {},
  ): Promise<T> {
    // This guard is required even though the sole caller (`mergePatients`) asserts `patient:merge`:
    // that is a service-level guard naming business intent, not the write choke point above.
    // Consequence: a merge also requires `patient:write` — rewriting patient rows (`mergedInto` +
    // tombstone) without write permission would be incoherent, so a merge-without-write grant in
    // `UserPolicy` fails closed here.
    this.assertWritable(ctx)
    const domainPatch = this.stripProtected(clearPatch)
    for (const key of Object.keys(domainPatch)) {
      if (!this.sealClearKeys.has(key)) {
        throw new Error(
          `${this.kind}.softDeleteWithClearPatch refuses sealed field « ${key} » (clear keys only).`,
        )
      }
    }

    const result = await this.db.transaction('rw', this.writeScope(), async () => {
      this.options.faultHook?.('begin')
      const current = await this.table.get(id)
      if (!current) throw new EntityNotFoundError(this.kind, id)
      if (current.deletedAt != null) return { entity: current }
      if (opts.expectedVersion != null && current.version !== opts.expectedVersion) {
        throw new StaleWriteError(id, opts.expectedVersion, current.version)
      }

      const hlc = await this.advanceHlc(ctx.deviceId)
      this.options.faultHook?.('after-hlc')
      const now = nowIso()
      const nextVersion = current.version + 1
      const changedFields = [...Object.keys(domainPatch), 'deletedAt']
      const fieldMeta: Record<string, FieldMeta> = {
        ...current.fieldMeta,
        ...buildFieldMeta(changedFields, hlc, ctx.deviceId),
      }
      const next = {
        ...current,
        ...domainPatch,
        deletedAt: now,
        deletedBy: ctx.userId,
        deleteReason: reason,
        del: 1,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      } as T

      await this.table.put(next)
      this.options.faultHook?.('after-entity')

      const patchRecord: Record<string, unknown> = {
        ...domainPatch,
        deletedAt: now,
        deletedBy: ctx.userId,
        deleteReason: reason,
        del: 1,
        version: nextVersion,
        updatedAt: now,
        updatedBy: ctx.userId,
        updatedDevice: ctx.deviceId,
        updatedAtHlc: hlc,
        fieldMeta,
      }
      const { seq, changeId } = await this.appendChangeLog(
        'delete',
        id,
        nextVersion,
        current.version,
        hlc,
        now,
        ctx,
        changedFields,
        patchRecord,
      )
      this.options.faultHook?.('after-changelog')

      this.options.faultHook?.('before-readback')
      await this.options.beforeReadBack?.(this.db, id)
      await this.assertReadBack(id, nextVersion, seq, changeId)
      return { entity: next, logRef: { seq, changeId, patch: patchRecord } }
    })
    return this.finishWrite(result.entity, result.logRef)
  }

  private triggersDerive(patchKeys: string[]): boolean {
    return shouldTriggerDerive(patchKeys, this.options.deriveTriggers)
  }

  /** Transparent decryption on read — see {@link hydrateSealedEntity}. */
  private hydrate(entity: T): Promise<T> {
    return hydrateSealedEntity(entity, this.kind, this.keyProvider, this.sealClearKeys)
  }

  /** Session-scoped Patient projection — see {@link projectEntityForReader}. */
  private projectForReader(entity: T): T {
    return projectEntityForReader(entity, this.kind, this.readGuard)
  }

  private async hydrateForRead(entity: T): Promise<T> {
    return this.projectForReader(await this.hydrate(entity))
  }

  /** Strips the `enc` envelope from a mutation-returned entity. */
  private stripEnc(entity: T): T {
    return stripEncEnvelope(entity)
  }

  /** Read one active entity (tombstones hidden), decrypted if sealed. */
  async get(id: string): Promise<T | undefined> {
    this.assertReadAllowed()
    const e = await this.table.get(id)
    if (!e || e.deletedAt != null) return undefined
    return this.hydrateForRead(e)
  }

  /** Raw read, tombstones included (audit, sync, crash-test), decrypted if sealed. */
  async getIncludingDeleted(id: string): Promise<T | undefined> {
    this.assertReadAllowed()
    const e = await this.table.get(id)
    return e ? this.hydrateForRead(e) : undefined
  }

  /** All active entities (`del` index), each decrypted if sealed. Prefer a filtered/indexed
   *  query when the table can grow (appointments, invoices, research exports). */
  async listActive(opts?: { limit?: number }): Promise<T[]> {
    this.assertReadAllowed()
    const collection = this.table.where('del').equals(0)
    const rows =
      opts?.limit != null ? await collection.limit(opts.limit).toArray() : await collection.toArray()
    return Promise.all(rows.map((r) => this.hydrateForRead(r)))
  }

  /**
   * Decrypts rows the caller already has, without a second IndexedDB read per row. Same permission
   * check and decryption as every other read (`assertReadAllowed`), just without the redundant
   * round trip.
   */
  async hydrateRows(rows: readonly T[]): Promise<T[]> {
    this.assertReadAllowed()
    return hydrateRowsBounded(rows, (row) => this.hydrateForRead(row))
  }

  /** All soft-deleted entities (`del` index), each decrypted if sealed. Admin reactivation UI only. */
  async listDeleted(opts?: { limit?: number }): Promise<T[]> {
    this.assertReadAllowed()
    const collection = this.table.where('del').equals(1)
    const rows =
      opts?.limit != null ? await collection.limit(opts.limit).toArray() : await collection.toArray()
    return Promise.all(rows.map((r) => this.hydrateForRead(r)))
  }
}
