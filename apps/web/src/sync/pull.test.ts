import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { mergeInboundEntity, pullAll, pullEntityType, selectPullTargets } from './pull'
import { advancePullCursor, readPullCursor } from './pullCursor'
import { SINGLETON } from '@kenelafia/domain/identity'
import {
  hlcNewer,
  SYNCABLE_ENTITY_KINDS,
  type EntityPayload,
  type PasswordHash,
  type SyncSummaryResponse,
} from '@kenelafia/api-contract'

/** A stored hash's shape; never verified here, so its digest is a placeholder. */
const FAKE_HASH: PasswordHash = {
  kdf: 'argon2id',
  hash: 'h',
  salt: 's',
  iterations: 2,
  memory: 19_456,
  parallelism: 1,
}

let db: KenelafiaDB
let counter = 0
let dbName: string

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'u1', role: 'ItAdmin' }

const meta = {
  siteId: 'site-1',
  originDeviceId: 'd-remote',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u-remote',
  createdDevice: 'd-remote',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u-remote',
  updatedDevice: 'd-remote',
  updatedAtHlc: '000000001700000:00001:d-remote',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

beforeEach(() => {
  dbName = `test-pull-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

function pregnancyPayload(over: Partial<EntityPayload> = {}): EntityPayload {
  return {
    ...meta,
    id: 'preg-1',
    kind: 'Pregnancy',
    patientId: 'p-1',
    lmp: '2026-06-01',
    status: 'ongoing',
    ...over,
  }
}

describe('mergeInboundEntity — the decision the pull applies to each entity', () => {
  const older = '000000001600000:00001:d-local'
  const newer = '000000001800000:00001:d-remote'

  it('applies an entity that is absent locally, as a Dexie row', () => {
    const merged = mergeInboundEntity('Pregnancy', pregnancyPayload(), undefined, false)
    expect(merged.outcome).toBe('applied')
    if (merged.outcome !== 'applied') return
    expect(merged.row).toMatchObject({ id: 'preg-1', kind: 'Pregnancy', status: 'ongoing', del: 0 })
  })

  it('marks a tombstone del: 1, the index mirror of deletedAt', () => {
    const merged = mergeInboundEntity(
      'Pregnancy',
      pregnancyPayload({ deletedAt: '2026-01-02T00:00:00.000Z' }),
      undefined,
      false,
    )
    expect(merged.outcome === 'applied' && merged.row.del).toBe(1)
  })

  it('replaces an older local version', () => {
    const merged = mergeInboundEntity(
      'Pregnancy',
      pregnancyPayload({ status: 'completed', updatedAtHlc: newer }),
      { updatedAtHlc: older, status: 'ongoing' },
      false,
    )
    expect(merged.outcome === 'applied' && merged.row.status).toBe('completed')
  })

  it('skips an incoming version that is not newer than the local one', () => {
    const local = { updatedAtHlc: newer }
    expect(
      mergeInboundEntity('Pregnancy', pregnancyPayload({ updatedAtHlc: older }), local, false),
    ).toEqual({ outcome: 'skipped' })
    expect(
      mergeInboundEntity('Pregnancy', pregnancyPayload({ updatedAtHlc: newer }), local, false),
    ).toEqual({ outcome: 'skipped' })
  })

  it('takes what the server merged, even over a copy stamped later', () => {
    // Only a server restored from a backup serves a merged record older than the local copy: the
    // copy is what it lost, and kept it would stay wrong until someone edited the record.
    const local = { updatedAtHlc: newer }
    const merged = mergeInboundEntity(
      'Pregnancy',
      pregnancyPayload({ updatedAtHlc: older, status: 'completed' }),
      local,
      false,
      true,
    )
    expect(merged.outcome === 'applied' && merged.row.status).toBe('completed')
  })

  it('holds an entity with an unpushed local write, even when the incoming one is newer', () => {
    expect(
      mergeInboundEntity(
        'Pregnancy',
        pregnancyPayload({ updatedAtHlc: newer }),
        { updatedAtHlc: older },
        true,
      ),
    ).toEqual({ outcome: 'held' })
  })

  it('refuses an unreadable shape before anything else — held or not', () => {
    const future = pregnancyPayload({ schemaVersion: 99 })
    expect(mergeInboundEntity('Pregnancy', future, undefined, false)).toEqual({
      outcome: 'incompatible',
    })
    expect(mergeInboundEntity('Pregnancy', future, undefined, true)).toEqual({
      outcome: 'incompatible',
    })
  })

  it('throws on an entity of another kind than the pulled type', () => {
    expect(() =>
      mergeInboundEntity('Pregnancy', { ...pregnancyPayload(), kind: 'Encounter' }, undefined, false),
    ).toThrow(/Type mismatch/)
  })

  it('keeps the local passwordHash and last sign-in when a User is pulled', () => {
    const localHash = { ...FAKE_HASH, hash: 'h-local' }
    const lastSuccessfulLoginAt = '2026-11-20T08:15:00.000Z'
    const merged = mergeInboundEntity(
      'User',
      { ...meta, id: 'u-1', kind: 'User', name: 'Dr Serveur', role: 'Physician', updatedAtHlc: newer },
      { updatedAtHlc: older, name: 'Dr Local', passwordHash: localHash, lastSuccessfulLoginAt },
      false,
    )
    expect(merged.outcome).toBe('applied')
    if (merged.outcome !== 'applied') return
    expect(merged.row.name).toBe('Dr Serveur')
    expect(merged.row.passwordHash).toEqual(localHash)
    expect(merged.row.lastSuccessfulLoginAt).toBe(lastSuccessfulLoginAt)
  })
})

describe('pullEntityType — data-loss protection (#5)', () => {
  /** Fake fetch returning the supplied list of entities. */
  function fakeFetch(entities: EntityPayload[]): typeof fetch {
    return (() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ entities }),
      })) as unknown as typeof fetch
  }

  it('does NOT overwrite an entity that has an unpushed local write (held back)', async () => {
    // Repositories built with a DEK, as in production: without a key the repository writes in
    // plaintext (repository.ts:308), so every sealed field reads back off the raw row and the
    // suite stays green on broken code.
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    // Local write → changeLog entry with syncState 'pending' (never pushed).
    const a = await repos.pregnancies.create(
      { patientId: 'p-1', lmp: '2026-06-01', status: 'ongoing' },
      ctx,
    )
    const newerHlc = a.updatedAtHlc.replace(
      /^(\d+):(\d+):/,
      (_, ms, ctr) => `${Number(ms) + 60_000}:${Number(ctr) + 1}:`,
    )
    // The server returns a more recent version of the same pregnancy (different field).
    const server = pregnancyPayload({
      id: a.id,
      status: 'completed',
      deliveryDate: '2026-06-05',
      updatedAtHlc: newerHlc,
      version: a.version + 1,
    })
    const report = await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([server]),
    })
    expect(report).toMatchObject({ fetched: 1, applied: 0, skipped: 0, held: 1 })
    // The unpushed local data is intact (not clobbered by the server snapshot).
    expect((await db.pregnancies.get(a.id))?.status).toBe('ongoing')
  })

  it('applies a server entity with NO local conflict (no pending local write)', async () => {
    const report = await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([pregnancyPayload({ id: 'preg-remote' })]),
    })
    expect(report).toMatchObject({ fetched: 1, applied: 1, skipped: 0, held: 0 })
    expect((await db.pregnancies.get('preg-remote'))?.status).toBe('ongoing')
  })

  it('reads the page existence in ONE batched bulkGet, never a get-per-entity (#346)', async () => {
    // The LWW comparison needs each entity's current local row: 500 sequential IndexedDB `get`s
    // inside the write transaction would lengthen it and starve the UI on entry-level hardware, so
    // one `bulkGet` per page is used instead. Oracle: reverting to a per-entity `get` makes
    // `getSpy` fire once per entity and drops `bulkGet` to zero.
    const table = db.table('pregnancies')
    const getSpy = vi.spyOn(table, 'get')
    const bulkGetSpy = vi.spyOn(table, 'bulkGet')
    const page = [
      pregnancyPayload({ id: 'a1' }),
      pregnancyPayload({ id: 'a2' }),
      pregnancyPayload({ id: 'a3' }),
      pregnancyPayload({ id: 'a4' }),
    ]
    const report = await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch(page),
    })
    expect(report).toMatchObject({ fetched: 4, applied: 4 })
    expect(bulkGetSpy).toHaveBeenCalledTimes(1)
    expect(bulkGetSpy).toHaveBeenCalledWith(['a1', 'a2', 'a3', 'a4'])
    expect(getSpy).not.toHaveBeenCalled()
    getSpy.mockRestore()
    bulkGetSpy.mockRestore()
  })

  it('scopes the anti-loss scan to this type via the [entityType+syncState] index (#346)', async () => {
    // The pull's held-back check must read only this type's unpushed rows, not the whole outbox.
    // Oracle: `pendingEntityIds` is the sole changeLog query in a pull, so `changeLog.where` must be
    // invoked with the compound index — a `where('syncState')` full scan would fail this assertion,
    // and removing that index would make the query throw a SchemaError.
    const whereSpy = vi.spyOn(db.changeLog, 'where')
    await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([pregnancyPayload({ id: 'preg-scan' })]),
    })
    expect(whereSpy).toHaveBeenCalledWith('[entityType+syncState]')
    whereSpy.mockRestore()
  })

  it('passes sinceHlc to the fetch when a local cursor exists', async () => {
    await advancePullCursor(db, 'Pregnancy', '000000001700000:00001:d-remote')
    let captured = ''
    const fetchFn = ((input: RequestInfo | URL) => {
      captured = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ entities: [] }),
      })
    }) as unknown as typeof fetch
    await pullEntityType(db, 'Pregnancy', { baseUrl: 'http://test', token: 'tok', fetchFn })
    expect(captured).toContain('sinceHlc=')
    expect(captured).toContain(encodeURIComponent('000000001700000:00001:d-remote'))
  })

  it('reconciles duplicate usernames after a User merge', async () => {
    await db.singletons.put({
      key: SINGLETON.site,
      siteId: 'site-1',
      name: 'Test',
      codePrefix: 'TST',
      createdAt: '2026-01-01T00:00:00.000Z',
      enrolledBy: 'u1',
    })
    await db.singletons.put({
      key: SINGLETON.device,
      deviceId: 'device-1',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    // Repositories built with a DEK, as in production: without a key the repository writes in
    // plaintext (repository.ts:308), so every sealed field reads back off the raw row and the
    // suite stays green on broken code.
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const localId = 'zzzz-0000-0000-0000-000000000099'
    const local = await repos.users.create(
      {
        id: localId,
        name: 'Awa Local',
        username: 'atraore',
        role: 'Physician',
        passwordHash: { ...FAKE_HASH, hash: 'h-local' },
      },
      ctx,
    )
    const remoteId = 'aaaa-0000-0000-0000-000000000001'
    const report = await pullEntityType(db, 'User', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([
        {
          ...meta,
          id: remoteId,
          kind: 'User',
          name: 'Awa Remote',
          username: 'atraore',
          role: 'Physician',
          updatedAtHlc: '000000001800000:00001:d-remote',
        },
      ]),
    })
    expect(report.applied).toBe(1)
    const localRow = await db.users.get(local.id)
    const remoteRow = await db.users.get(remoteId)
    // Local holds the password hash; a passwordless pull twin cannot take the login.
    expect(localRow?.username).toBe('atraore')
    expect(remoteRow?.username).toBe(`atraore-${remoteId.replace(/-/g, '').slice(0, 4)}`)
  })
})

/**
 * A workstation must refuse a record whose shape it cannot read. The server cannot catch this —
 * its `payload` column is opaque JSONB — so the break remains between two workstations on
 * different application versions, where a renamed field would read to the older one as a
 * deletion, which it would then push back.
 *
 * The refused version is written as the literal `99` rather than `SCHEMA_VERSION + 1`: an oracle
 * computed from the code under test would follow it wherever it went. If `SCHEMA_VERSION` ever
 * reaches 99 these tests fail loudly, which is the correct outcome — they must be reconsidered,
 * not silently re-based.
 */
describe('pullEntityType — refuses a shape this build cannot read (#74)', () => {
  function fakeFetch(entities: EntityPayload[]): typeof fetch {
    return (() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ entities }),
      })) as unknown as typeof fetch
  }

  it('applies the versions it does know how to read, the current one and an absent stamp', () => {
    expect(mergeInboundEntity('Pregnancy', pregnancyPayload(), undefined, false).outcome).toBe('applied')
    // A purged tombstone keeps only its delete bookkeeping, `schemaVersion` not among it.
    const unstamped = pregnancyPayload()
    delete unstamped.schemaVersion
    expect(mergeInboundEntity('Pregnancy', unstamped, undefined, false).outcome).toBe('applied')
  })

  it('reports the refusal and leaves the local row untouched', async () => {
    const report = await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([pregnancyPayload({ id: 'preg-future', schemaVersion: 99 })]),
    })
    expect(report).toMatchObject({ fetched: 1, applied: 0, incompatible: 1 })
    expect(await db.pregnancies.get('preg-future')).toBeUndefined()
  })

  /**
   * Refusing a record while advancing the cursor past it is not a protection: it is a quieter way
   * to lose the record, since the updated build never asks for it again.
   */
  it('holds the cursor BELOW a refused record so an updated build receives it again', async () => {
    const refusedHlc = '000000001800000:00001:d-remote'
    const report = await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([
        // A readable record newer than the refused one. Advancing the cursor over it — the naive
        // "advance across whatever we applied" — would strand the refused record for good.
        pregnancyPayload({ id: 'preg-newer', updatedAtHlc: '000000001900000:00001:d-remote' }),
        pregnancyPayload({ id: 'preg-future', schemaVersion: 99, updatedAtHlc: refusedHlc }),
      ]),
    })
    expect(report).toMatchObject({ applied: 1, incompatible: 1 })
    const cursor = await readPullCursor(db, 'Pregnancy')
    // Strictly below the refused HLC: the next pull asks the server from there and gets it again.
    expect(cursor === undefined || hlcNewer(refusedHlc, cursor)).toBe(true)
  })

  /**
   * Same argument as the refused record above, applied to a held one. A hold is not a refusal of
   * the data, it is a postponement: the entity was deliberately not written because a local
   * unpushed edit would have been clobbered. But the cursor is a strict watermark, so advancing it
   * over the held record means the next pull never asks for it again.
   *
   * Nothing recovers it later: once the local edit is pushed, `mergePayloadFieldAware` keeps the
   * existing `updatedAtHlc` when the incoming entity is older, so the server row stays at the
   * peer's HLC — below the cursor — and the workstation displays its own stale copy indefinitely.
   */
  it('holds the cursor BELOW a HELD record so the postponed entity is delivered again', async () => {
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const a = await repos.pregnancies.create(
      { patientId: 'p-1', lmp: '2026-06-01', status: 'ongoing' },
      ctx,
    )
    const shift = (hlc: string, seconds: number): string =>
      hlc.replace(/^(\d+):(\d+):/, (_, ms, ctr) => `${Number(ms) + seconds * 1000}:${Number(ctr) + 1}:`)
    const heldHlc = shift(a.updatedAtHlc, 60)
    const newerHlc = shift(a.updatedAtHlc, 120)

    const report = await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([
        // A record newer than the held one: advancing the cursor across it is what strands the hold.
        pregnancyPayload({ id: 'preg-newer', updatedAtHlc: newerHlc }),
        pregnancyPayload({
          id: a.id,
          status: 'completed',
          updatedAtHlc: heldHlc,
          version: a.version + 1,
        }),
      ]),
    })
    expect(report).toMatchObject({ applied: 1, held: 1 })
    const cursor = await readPullCursor(db, 'Pregnancy')
    expect(cursor === undefined || hlcNewer(heldHlc, cursor)).toBe(true)
  })

  it('still advances the cursor over records older than the refused one', async () => {
    const olderHlc = '000000001700000:00001:d-remote'
    await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fakeFetch([
        pregnancyPayload({ id: 'preg-older', updatedAtHlc: olderHlc }),
        pregnancyPayload({
          id: 'preg-future',
          schemaVersion: 99,
          updatedAtHlc: '000000001800000:00001:d-remote',
        }),
      ]),
    })
    // A refusal must not freeze the cursor at zero either — everything before it is settled.
    expect(await readPullCursor(db, 'Pregnancy')).toBe(olderHlc)
  })
})

describe('pullAll — server-side RBAC tolerance (2026-07-17)', () => {
  /** Fetch that returns 403 for one entity type (role not permitted) and empty pages for the rest. */
  function fetchForbidding(forbiddenType: string): typeof fetch {
    return ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes(`/entities/${forbiddenType}`)) {
        return Promise.resolve({
          ok: false,
          status: 403,
          json: () => Promise.resolve({ code: 'auth.role_required' }),
        })
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ entities: [] }) })
    }) as unknown as typeof fetch
  }

  it('skips a 403 entity type and keeps syncing the rest — least privilege, not a failure', async () => {
    const report = await pullAll(db, {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: fetchForbidding('Patient'),
    })

    const patient = report.types.find((t) => t.entityType === 'Patient')
    expect(patient?.forbidden).toBe(true)
    expect(patient).toMatchObject({ fetched: 0, applied: 0 })

    // Every other type completed normally — a single 403 must not abort the whole pull.
    const others = report.types.filter((t) => t.entityType !== 'Patient')
    expect(others.length).toBeGreaterThan(0)
    expect(others.every((t) => t.forbidden === false)).toBe(true)
  })
})

/**
 * The pure decision: given the server's changed-types summary and the local cursors, which kinds
 * (and whether the purge feed) actually need pulling. A kind is pulled iff the server's max HLC is
 * strictly newer than the local cursor — the exact condition under which `GET /entities/:type`
 * (`WHERE updated_at_hlc > cursor`) would return a row.
 */
describe('selectPullTargets — the skip-unchanged decision (#346)', () => {
  const dev = 'd-remote'
  const hlc = (n: number) => `${String(n).padStart(15, '0')}:00001:${dev}`
  const summary = (
    maxHlcByType: Partial<Record<string, string>>,
    maxPurgeSeq = 0,
  ): SyncSummaryResponse => ({ maxHlcByType, maxPurgeSeq, serverTime: '' })

  it('pulls a type whose server max is strictly newer than the cursor', () => {
    const t = selectPullTargets(summary({ Patient: hlc(200) }), {
      cursors: { Patient: hlc(100) },
      purgeSeq: 0,
    })
    expect(t.types).toEqual(['Patient'])
  })

  it('skips a type whose server max EQUALS the cursor (a real pull would return nothing)', () => {
    const t = selectPullTargets(summary({ Patient: hlc(100) }), {
      cursors: { Patient: hlc(100) },
      purgeSeq: 0,
    })
    expect(t.types).toEqual([])
  })

  it('skips a type whose server max is OLDER than the cursor (purged max row)', () => {
    const t = selectPullTargets(summary({ Patient: hlc(50) }), {
      cursors: { Patient: hlc(100) },
      purgeSeq: 0,
    })
    expect(t.types).toEqual([])
  })

  it('pulls a type present in the summary for which no local cursor exists yet (first sync)', () => {
    const t = selectPullTargets(summary({ Patient: hlc(100) }), { cursors: {}, purgeSeq: 0 })
    expect(t.types).toEqual(['Patient'])
  })

  it('skips a type absent from the summary (no rows server-side, or not readable by this role)', () => {
    const t = selectPullTargets(summary({}), { cursors: { Patient: hlc(100) }, purgeSeq: 0 })
    expect(t.types).toEqual([])
  })

  it('pulls the purge feed only when the summary seq is strictly beyond the cursor', () => {
    expect(selectPullTargets(summary({}, 5), { cursors: {}, purgeSeq: 4 }).pullPurges).toBe(true)
    expect(selectPullTargets(summary({}, 5), { cursors: {}, purgeSeq: 5 }).pullPurges).toBe(false)
    expect(selectPullTargets(summary({}, 5), { cursors: {}, purgeSeq: 6 }).pullPurges).toBe(false)
  })

  it('keeps contract order for the kinds it selects (stable, deterministic pulls)', () => {
    const all: Partial<Record<string, string>> = {}
    for (const k of SYNCABLE_ENTITY_KINDS) all[k] = hlc(100)
    const t = selectPullTargets(summary(all), { cursors: {}, purgeSeq: 0 })
    expect(t.types).toEqual([...SYNCABLE_ENTITY_KINDS])
  })
})

/**
 * `pullAll` wired to the summary: a no-op cycle must cost one probe, not ~27 serial entity GETs,
 * and a server too old to serve the probe must fall back to pulling everything (never a
 * correctness dependency on the optimisation).
 */
describe('pullAll — changed-types summary drives what is pulled (#346)', () => {
  const dev = 'd-remote'
  const hlc = (n: number) => `${String(n).padStart(15, '0')}:00001:${dev}`

  /** Fetch that records every URL and answers summary / purges / entities from the given plan. */
  function recordingFetch(plan: {
    summary?: SyncSummaryResponse | { httpStatus: number }
    urls: string[]
  }): typeof fetch {
    return ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      plan.urls.push(url)
      if (url.includes('/sync/summary')) {
        if (plan.summary && 'httpStatus' in plan.summary) {
          return Promise.resolve({
            ok: false,
            status: plan.summary.httpStatus,
            json: () => Promise.resolve({}),
          })
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(plan.summary) })
      }
      if (url.includes('/sync/purges')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ purges: [] }) })
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ entities: [] }) })
    }) as unknown as typeof fetch
  }

  const entityKindsHit = (urls: string[]) =>
    urls
      .filter((u) => u.includes('/entities/'))
      .map((u) => decodeURIComponent(u.split('/entities/')[1].split('?')[0]))

  it('pulls ONLY the kinds the summary reports changed, and probes once', async () => {
    // Pregnancy is fully synced (cursor == server max) → must be skipped; Patient has never synced
    // but the server has rows → must be pulled. Every other kind is absent from the summary.
    await advancePullCursor(db, 'Pregnancy', hlc(500))
    const urls: string[] = []
    await pullAll(db, {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: recordingFetch({
        summary: {
          maxHlcByType: { Patient: hlc(300), Pregnancy: hlc(500) },
          maxPurgeSeq: 0,
          serverTime: '',
        },
        urls,
      }),
    })
    expect(urls.filter((u) => u.includes('/sync/summary'))).toHaveLength(1)
    expect(entityKindsHit(urls)).toEqual(['Patient'])
    // Nothing erased (maxPurgeSeq 0 == cursor 0) → the erasure feed GET is skipped too.
    expect(urls.some((u) => u.includes('/sync/purges'))).toBe(false)
  })

  it('pulls the erasure feed when the summary seq is beyond the local purge cursor', async () => {
    const urls: string[] = []
    await pullAll(db, {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: recordingFetch({
        summary: { maxHlcByType: {}, maxPurgeSeq: 7, serverTime: '' },
        urls,
      }),
    })
    expect(urls.some((u) => u.includes('/sync/purges'))).toBe(true)
    expect(entityKindsHit(urls)).toEqual([])
  })

  it('falls back to pulling EVERY type when the server cannot serve the summary (old server)', async () => {
    const urls: string[] = []
    const report = await pullAll(db, {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: recordingFetch({ summary: { httpStatus: 404 }, urls }),
    })
    // Fail-safe: a missing summary must never skip a type. Every syncable kind is pulled, and the
    // erasure feed with them.
    expect(entityKindsHit(urls).sort()).toEqual([...SYNCABLE_ENTITY_KINDS].sort())
    expect(urls.some((u) => u.includes('/sync/purges'))).toBe(true)
    expect(report.types).toHaveLength(SYNCABLE_ENTITY_KINDS.length)
  })
})
