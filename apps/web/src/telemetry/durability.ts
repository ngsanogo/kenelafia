import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { Repository, type WriteContext, type WritePhase } from '@/repo/repository'
import type { DebugRecord } from '@kenelafia/domain/entities'
import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import { SYNC_META_KEYS } from '@kenelafia/domain/syncMeta'
import { DurabilityAssertionError, InjectedFaultError } from '@kenelafia/domain/errors'
import { readHlc } from '@/app/runtime'
import { hlcToString } from '@/core/hlc'
import type { KeyProvider } from '@/repo/keyProvider'
import { securityOptions } from '@/repo/sealOptions'
import { awaitPendingChangeLogSeals, openChangeLogPatch } from '@/repo/auditSeal'

const WRITE_PHASES: readonly WritePhase[] = [
  'begin',
  'after-hlc',
  'after-entity',
  'after-changelog',
  'before-readback',
]
const META_KEYS = new Set<string>(SYNC_META_KEYS)

/**
 * Crash-test / durability bench. Proves on an ISOLATED disposable database:
 *  1. full rollback under fault injected at transaction end (no half-written state);
 *  2. state ⇔ log ⇔ HLC consistency after a write batch;
 *  3. log replay (WAL) reconstructs EXACTLY the stored state;
 *  4. strict HLC monotonicity in log order;
 *  5. deterministic fuzz (seeded PRNG): invariants hold after each operation;
 *  6. the bench actually ran in the mode it claims (sealed / cleartext).
 *
 * Reused as-is by Vitest and by the app's "Durability diagnostic" screen.
 *
 * Runs UNDER KEY by default: the sealed path is the harder of the two — the entity is sealed
 * INSIDE the transaction, the log patch JUST AFTER (Web Crypto is async, and waiting for anything
 * inside a Dexie transaction would commit it, so sealing inside would destroy the very atomicity
 * the log exists to guarantee). Passing no key instead proves the other real state: vault not
 * provisioned (migration window), cleartext writes.
 */

interface DurabilityCheck {
  name: string
  passed: boolean
  detail: string
}

export interface DurabilityReport {
  allPassed: boolean
  checks: DurabilityCheck[]
  stats: {
    created: number
    updated: number
    deleted: number
    changeLogEntries: number
    finalHlc: string
  }
  durationMs: number | null
}

export interface DurabilityOptions {
  dbName?: string
  batch?: number
  fuzzOps?: number
  seed?: number
  /**
   * Session DEK — the bench then exercises the workstation's REAL write path: entity sealed inside
   * the transaction, log patch sealed JUST AFTER (crypto cannot run inside a Dexie transaction, it
   * would commit — cf. `Repository.sealChangeLogAfterWrite`). Without a key, it exercises a
   * workstation whose vault is not yet provisioned instead (migration window, cleartext writes).
   */
  keyProvider?: KeyProvider
}

const CTX: WriteContext = {
  siteId: 'selftest-site',
  deviceId: 'selftest-device',
  userId: 'selftest-user',
  role: 'ItAdmin',
}

/** Deterministic PRNG (mulberry32) → reproducible fuzz (no Math.random). */
/** ECMAScript ToInt32, the 32-bit wrap mulberry32 relies on. */
function toInt32(n: number): number {
  const truncated = Math.trunc(n)
  const modulo = ((truncated % 4294967296) + 4294967296) % 4294967296
  return modulo >= 2147483648 ? modulo - 4294967296 : modulo
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = toInt32(a)
    a = toInt32(a + 0x6d2b79f5)
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Stable structural equality (key order independent). */
function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      out[k] = sortKeys((value as Record<string, unknown>)[k])
    }
    return out
  }
  return value
}

export async function runDurabilitySuite(options: DurabilityOptions = {}): Promise<DurabilityReport> {
  const dbName = options.dbName ?? 'kenelafia-durability-selftest'
  const batch = options.batch ?? 30
  const fuzzOps = options.fuzzOps ?? 60
  const seed = options.seed ?? 0x9e3779b9

  const startedAt = safeNow()
  await Dexie.delete(dbName) // clean start
  const db = openDb(dbName)
  const checks: DurabilityCheck[] = []
  let created = 0
  let updated = 0
  let deleted = 0

  const keyProvider = options.keyProvider
  const dek = keyProvider?.getDek()

  try {
    // ---- Check 1: atomic rollback under fault injected at transaction end ----
    checks.push(await checkAtomicRollback(db, keyProvider))

    // ---- Write batch via the real repository ----
    const repos = makeRepositories(db, keyProvider, undefined, {
      allowCleartextWrites: keyProvider?.getDek() == null,
    })
    const rand = mulberry32(seed)
    const ids: string[] = []
    for (let i = 0; i < batch; i++) {
      const e = await repos.debugRecords.create({ label: `rec-${i}`, payload: `v0-${i}` }, CTX)
      ids.push(e.id)
      created++
    }
    // deterministic fuzz: random update / delete, invariants checked at the end
    for (let i = 0; i < fuzzOps; i++) {
      const id = ids[Math.floor(rand() * ids.length)]
      const cur = await repos.debugRecords.getIncludingDeleted(id)
      if (!cur || cur.deletedAt != null) continue
      if (rand() < 0.25) {
        await repos.debugRecords.softDelete(id, 'fuzz', CTX)
        deleted++
      } else {
        await repos.debugRecords.update(id, { payload: `v${i}-${id.slice(0, 4)}` }, CTX)
        updated++
      }
    }

    // What we compare, and WHY it's the RAW row not the hydrated entity: the invariant is "log replay
    // reconstructs the STORED state". Stored state IS the sealed row, and the log patch carries that
    // same sealed row (repository.ts: a `create` patch is the already-sealed entity). Comparing a
    // hydrated entity to that patch would compare cleartext to ciphertext. Comparing two `enc` blobs
    // does prove something: if the replayed blob matches the stored blob, both decrypt to the same
    // content. What must be DECRYPTED is the log envelope (`encPatch`), set after the transaction —
    // otherwise replay starts from an empty patch.
    //
    // Log patch sealing runs AFTER the transaction (WebCrypto is async and cannot run inside a Dexie
    // tx), so the bench must wait for pending seals before judging the log, or it would catch patches
    // mid-flight and report a race as a product defect.
    const sealState = await awaitPendingChangeLogSeals(db)

    const entities = await db.debugRecords.toArray()
    const rawLog = await db.changeLog.orderBy('seq').toArray()
    const log: ChangeLogEntry[] = await Promise.all(
      rawLog.map(async (e) => ({ ...e, patch: await openChangeLogPatch(dek, e), encPatch: undefined })),
    )

    // ---- Check 2: state ⇔ log consistency ----
    checks.push(checkStateLogConsistency(entities, log))
    // ---- Check 3: log replay reconstructs state ----
    checks.push(checkReplayReconstructsState(entities, log))
    // ---- Check 4: changedFields = real delta (log = delta stream, not disguised snapshot) ----
    checks.push(checkChangedFieldsAccuracy(log))
    // ---- Check 5: strict HLC monotonicity ----
    checks.push(checkHlcMonotonic(log))
    // ---- Check 6: no orphan entity / no orphan log entry ----
    checks.push(checkNoOrphans(entities, log))
    // ---- Check 7: bench ran in the mode it claims ----
    checks.push(checkSealingMatchesMode(entities, rawLog, dek != null, sealState.failures))

    const finalHlc = hlcToString(await readHlc(db), CTX.deviceId)
    const allPassed = checks.every((c) => c.passed)
    return {
      allPassed,
      checks,
      stats: { created, updated, deleted, changeLogEntries: log.length, finalHlc },
      durationMs: startedAt == null ? null : safeElapsed(startedAt),
    }
  } finally {
    db.close()
    await Dexie.delete(dbName)
  }
}

async function checkAtomicRollback(
  db: KenelafiaDB,
  keyProvider?: KeyProvider,
): Promise<DurabilityCheck> {
  const name =
    'Atomic rollback (create/update/delete × 5 phases, read-back, allocation) — no half-written state'
  const problems: string[] = []

  const snapshot = async () => ({
    recs: await db.debugRecords.count(),
    log: await db.changeLog.count(),
    hlc: canonical(await readHlc(db)),
  })
  // Any faulted write must ABORT: entity, log, and HLC must not move.
  const expectRollback = async (label: string, action: () => Promise<unknown>) => {
    const before = await snapshot()
    let threw = false
    try {
      await action()
    } catch {
      threw = true
    }
    const after = await snapshot()
    if (!threw) problems.push(`${label}: did not throw`)
    if (after.recs !== before.recs) problems.push(`${label}: entities ${before.recs}→${after.recs}`)
    if (after.log !== before.log) problems.push(`${label}: log ${before.log}→${after.log}`)
    if (after.hlc !== before.hlc) problems.push(`${label}: HLC advanced despite rollback`)
  }
  // The faulted repo must be the REAL repo: same sealing options, same key. A bare repo would not
  // write the same way and would not prove real-path atomicity.
  const faultAt = (phase: WritePhase) =>
    new Repository<DebugRecord>(
      db,
      'DebugRecord',
      {
        ...securityOptions('DebugRecord'),
        allowCleartextWrites: keyProvider?.getDek() == null,
        faultHook: (p) => {
          if (p === phase) throw new InjectedFaultError(phase)
        },
      },
      keyProvider,
    )

  // 1) create × each phase
  for (const phase of WRITE_PHASES) {
    await expectRollback(`create@${phase}`, () =>
      faultAt(phase).create({ label: 'x', payload: 'y' }, CTX),
    )
  }

  // Clean witness record to fault update/delete against.
  const repos = makeRepositories(db, keyProvider, undefined, {
    allowCleartextWrites: keyProvider?.getDek() == null,
  })
  const seed = await repos.debugRecords.create({ label: 'seed', payload: 'v0' }, CTX)

  // 2) update × each phase — witness must stay intact (version 1, payload v0)
  for (const phase of WRITE_PHASES) {
    await expectRollback(`update@${phase}`, () =>
      faultAt(phase).update(seed.id, { payload: `x-${phase}` }, CTX),
    )
    // Read-back VIA REPO: `payload` is sealed; a raw read would be `undefined` and this check would
    // cry "witness mutated" on a perfectly intact witness.
    const cur = await repos.debugRecords.getIncludingDeleted(seed.id)
    if (cur?.version !== 1 || cur.payload !== 'v0') problems.push(`update@${phase}: witness mutated`)
  }

  // 3) softDelete × each phase — witness must not be deleted
  for (const phase of WRITE_PHASES) {
    await expectRollback(`delete@${phase}`, () => faultAt(phase).softDelete(seed.id, 'r', CTX))
    const cur = await repos.debugRecords.getIncludingDeleted(seed.id)
    if (!cur || cur.deletedAt != null) problems.push(`delete@${phase}: witness deleted despite rollback`)
  }

  // 4) Read-back (assertReadBack) DETECTS an intra-tx divergence and aborts.
  {
    const before = await snapshot()
    const corruptRepo = new Repository<DebugRecord>(
      db,
      'DebugRecord',
      {
        ...securityOptions('DebugRecord'),
        allowCleartextWrites: keyProvider?.getDek() == null,
        beforeReadBack: async (d, id) => {
          await d.debugRecords.delete(id) // erase the write just before read-back
        },
      },
      keyProvider,
    )
    let assertion = false
    try {
      await corruptRepo.create({ label: 'z', payload: 'z' }, CTX)
    } catch (e) {
      assertion = e instanceof DurabilityAssertionError
    }
    const after = await snapshot()
    if (!assertion) problems.push('read-back: DurabilityAssertionError not thrown on divergence')
    if (after.recs !== before.recs || after.log !== before.log || after.hlc !== before.hlc) {
      problems.push('read-back: state not rolled back after detected divergence')
    }
  }

  // 5) ALLOCATION path (readableId counter): counter write is rolled back too.
  {
    const counterKey = 'selftest-alloc-counter'
    const allocRepo = new Repository<DebugRecord>(db, 'DebugRecord', {
      ...securityOptions('DebugRecord'),
      allowCleartextWrites: keyProvider?.getDek() == null,
      allocate: async (d) => {
        const c = await d.readableIdCounters.get(counterKey)
        await d.readableIdCounters.put({ key: counterKey, next: (c?.next ?? 1) + 1 })
        return {}
      },
      faultHook: (p) => {
        if (p === 'before-readback') throw new InjectedFaultError(p)
      },
    })
    const before = await db.readableIdCounters.get(counterKey)
    let threw = false
    try {
      await allocRepo.create({ label: 'a', payload: 'b' }, CTX)
    } catch {
      threw = true
    }
    const after = await db.readableIdCounters.get(counterKey)
    if (!threw) problems.push('allocation: did not throw')
    if ((after?.next ?? null) !== (before?.next ?? null)) {
      problems.push('allocation: counter advanced despite rollback')
    }
  }

  return {
    name,
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? '15 op×phase combinations + read-back + allocation: all rolled back cleanly.'
        : problems.slice(0, 6).join(' ; '),
  }
}

function checkChangedFieldsAccuracy(log: ChangeLogEntry[]): DurabilityCheck {
  const name = 'changedFields matches real delta (log is a true delta stream)'
  const state = new Map<string, Record<string, unknown>>()
  const problems: string[] = []
  for (const entry of log) {
    const patch = entry.patch ?? {}
    if (entry.op === 'create') {
      state.set(entry.entityId, { ...patch })
      continue
    }
    const prev = state.get(entry.entityId)
    if (entry.op === 'update' && prev) {
      const actual = Object.keys(patch)
        .filter((k) => !META_KEYS.has(k) && canonical(patch[k]) !== canonical(prev[k]))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      const declared = [...entry.changedFields].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      if (canonical(actual) !== canonical(declared)) {
        problems.push(
          `seq ${entry.seq}: changedFields ${JSON.stringify(declared)} ≠ delta ${JSON.stringify(actual)}`,
        )
      }
    }
    if (prev) Object.assign(prev, patch)
  }
  return {
    name,
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? 'Each update declares exactly the changed business fields.'
        : problems.slice(0, 5).join(' ; '),
  }
}

function checkStateLogConsistency(entities: DebugRecord[], log: ChangeLogEntry[]): DurabilityCheck {
  const name = 'State ⇔ log consistency (contiguous versions, final version aligned)'
  const byId = new Map<string, ChangeLogEntry[]>()
  for (const e of log) {
    const arr = byId.get(e.entityId) ?? []
    arr.push(e)
    byId.set(e.entityId, arr)
  }
  const entityById = new Map(entities.map((e) => [e.id, e]))
  const problems: string[] = []

  for (const [id, entries] of byId) {
    // strictly increasing versions 1,2,3… and baseVersion = previous version
    for (let i = 0; i < entries.length; i++) {
      const expectedVersion = i + 1
      if (entries[i].version !== expectedVersion) {
        problems.push(`${id}: version ${entries[i].version} expected ${expectedVersion}`)
      }
      const expectedBase = i === 0 ? null : entries[i - 1].version
      if (entries[i].baseVersion !== expectedBase) {
        problems.push(`${id}: baseVersion ${entries[i].baseVersion} expected ${expectedBase}`)
      }
    }
    const last = entries[entries.length - 1]
    const ent = entityById.get(id)
    if (!ent) {
      problems.push(`${id}: entity missing while log exists`)
    } else if (ent.version !== last.version) {
      problems.push(`${id}: entity version ${ent.version} ≠ last log version ${last.version}`)
    }
  }
  return {
    name,
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? `${byId.size} entities consistent with the log.`
        : problems.slice(0, 5).join(' ; '),
  }
}

/**
 * Did the bench run in the mode it claims? Without this check, "we now run under key" would be an
 * ASSERTION, not a fact: a bench that silently lost its key would keep passing. Also applies to the
 * "Durability diagnostic" screen: the caregiver reads plainly whether encryption at rest on THEIR
 * workstation is actually active.
 */
function checkSealingMatchesMode(
  entities: DebugRecord[],
  rawLog: ChangeLogEntry[],
  sealed: boolean,
  sealFailures: number,
): DurabilityCheck {
  const name = sealed
    ? 'Encryption at rest ACTIVE: every row sealed, no sensitive field cleartext'
    : 'Workstation NOT encrypted (vault not provisioned): cleartext writes, assumed'
  const problems: string[] = []
  for (const e of entities) {
    const row = e as unknown as Record<string, unknown>
    if (sealed) {
      if (row.enc == null) problems.push(`${e.id}: row NOT sealed`)
      if (row.payload !== undefined) problems.push(`${e.id}: payload cleartext at rest`)
    } else if (row.enc != null) {
      problems.push(`${e.id}: sealed although no key was provided`)
    }
  }
  // Log patch is sealed AFTER the transaction (crypto cannot run inside it): at batch end, no patch
  // may remain cleartext.
  if (sealed) {
    const clearPatches = rawLog.filter((e) => e.patch != null).length
    if (clearPatches > 0) problems.push(`${clearPatches} log patch(es) remained cleartext`)
    // A failed seal must fail the bench rather than leave a cleartext patch unnoticed — a silent
    // protection is not a protection.
    if (sealFailures > 0) problems.push(`${sealFailures} patch seal(s) FAILED`)
  }
  return {
    name,
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? sealed
          ? `${entities.length} sealed rows, ${rawLog.length} sealed log patches.`
          : `${entities.length} cleartext rows (migration window).`
        : problems.slice(0, 5).join(' ; '),
  }
}

/**
 * Keys a SEALED row keeps cleartext at rest — scaffolding + entity `clearKeys` + `enc`. The set
 * comes from `sealOptions` (the SSOT the repo uses); the projection is intentionally rewritten here:
 * a bench reusing the code it verifies would prove less.
 */
const STORED_KEYS = new Set<string>([
  ...SYNC_META_KEYS,
  ...(securityOptions('DebugRecord').seal?.clearKeys ?? []),
  'id',
  'enc',
])

/**
 * Projects a REPLAYED record onto the shape actually stored.
 *
 * Why necessary, and why it is NOT a workaround: under sealing, an `update` log patch carries the
 * delta IN CLEARTEXT **and** the recalculated `enc` envelope (`repository.ts`), while the stored row
 * keeps only `enc` — cleartext is erased there (`materializeStoredRecord`). Cleartext in the patch is
 * not duplicate data: sync needs it on the wire. The log is therefore, by construction, a SUPERSET of
 * stored state.
 *
 * The true invariant is "the log DETERMINES stored state", not "log equals stored state". We compare
 * on equal keys. Cleartext (vault not provisioned): `enc` is absent and projection is identity.
 */
function projectToStoredShape(rebuilt: Record<string, unknown>): Record<string, unknown> {
  if (rebuilt.enc == null) return rebuilt
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rebuilt)) if (STORED_KEYS.has(k)) out[k] = v
  return out
}

function checkReplayReconstructsState(entities: DebugRecord[], log: ChangeLogEntry[]): DurabilityCheck {
  const name = 'Full log replay (WAL) reconstructs stored state exactly'
  const reconstructed = new Map<string, Record<string, unknown>>()
  for (const entry of log) {
    const patch = entry.patch ?? {}
    if (entry.op === 'create') {
      reconstructed.set(entry.entityId, { ...patch })
    } else {
      const acc = reconstructed.get(entry.entityId)
      if (!acc) continue
      Object.assign(acc, patch)
    }
  }
  const problems: string[] = []
  for (const ent of entities) {
    const rebuilt = reconstructed.get(ent.id)
    if (!rebuilt) {
      problems.push(`${ent.id}: no replay trace`)
      continue
    }
    if (canonical(projectToStoredShape(rebuilt)) !== canonical(ent)) {
      problems.push(`${ent.id}: replay ≠ state`)
    }
  }
  return {
    name,
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? `${entities.length} entities reconstructed identically.`
        : problems.slice(0, 5).join(' ; '),
  }
}

function checkHlcMonotonic(log: ChangeLogEntry[]): DurabilityCheck {
  const name = 'Strict HLC monotonicity in log order'
  const problems: string[] = []
  for (let i = 1; i < log.length; i++) {
    if (!(log[i].hlc > log[i - 1].hlc)) {
      problems.push(`seq ${log[i - 1].seq}→${log[i].seq}: ${log[i - 1].hlc} ≮ ${log[i].hlc}`)
    }
  }
  return {
    name,
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? `${log.length} strictly increasing timestamps.`
        : problems.slice(0, 5).join(' ; '),
  }
}

function checkNoOrphans(entities: DebugRecord[], log: ChangeLogEntry[]): DurabilityCheck {
  const name = 'No orphans (each entity has a create; each log entry, an entity)'
  const entityIds = new Set(entities.map((e) => e.id))
  const createdIds = new Set(log.filter((l) => l.op === 'create').map((l) => l.entityId))
  const loggedIds = new Set(log.map((l) => l.entityId))
  const problems: string[] = []
  for (const id of entityIds) if (!createdIds.has(id)) problems.push(`${id}: entity without create`)
  for (const id of loggedIds) if (!entityIds.has(id)) problems.push(`${id}: log without entity`)
  return {
    name,
    passed: problems.length === 0,
    detail: problems.length === 0 ? 'No orphans.' : problems.slice(0, 5).join(' ; '),
  }
}

// Clock-tolerant: in orchestration scripts Date.now may be unavailable.
function safeNow(): number | null {
  try {
    return Date.now()
  } catch {
    return null
  }
}
function safeElapsed(start: number): number | null {
  try {
    return Date.now() - start
  } catch {
    return null
  }
}
