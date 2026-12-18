import { afterEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import {
  applyChange,
  mergedRecordForPull,
  outcomeToAck,
  stripSealedCleartext,
  type ChangeResult,
  type EntityKind,
  type PushChangesRequest,
  type PushChangesResponse,
  type StoredEntity,
  type SyncStatusResponse,
  type SyncSummaryResponse,
} from '@kenelafia/api-contract'
import { HLC_ZERO, hlcFromString, hlcReceive, hlcToString, type HlcState } from '@/core/hlc'
import { generateDek, importDek } from '@/core/keyvault'
import { mulberry32 } from '@/demo/weightedCohort'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { recoverOutbox } from '@/repo/outbox'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { pullAll } from './pull'
import { pushAll } from './push'
import {
  assertServerIdentity,
  readDivergence,
  resumeAfterServerRollback,
  ServerDivergenceError,
} from './serverIdentity'
import { syncNow } from './syncNow'

/**
 * Synchronisation under a schedule drawn from a seed.
 *
 * Several workstations, each with its own database, write, push and pull in an order the seed
 * decides. The network loses requests and answers; a tab is closed while it waits for the server;
 * the clocks of the workstations disagree by up to two hours; the server sends its records a few at
 * a time. Then the network heals and every workstation syncs until nothing moves.
 *
 * At the end, each field of each record must hold, on the server and on every workstation, the
 * value of the write that carries the latest clock stamp. That expectation comes from a record of
 * every write kept beside the workstations, not from the merge code under test.
 *
 * The workstations run the real `syncNow`, `pushAll` and `pullAll`. The server is a stand-in: it
 * merges with the real rules (`applyChange`), numbers what it accepts (ADR 0006), stamps again a
 * merge that left the clock where it was, and answers a pull like `sync/routes.ts`. What it leaves
 * out (the role gates, the identity vault, the erasure feed) the server suites cover.
 *
 * A second schedule also backs the server up and restores it from one of its backups, as an
 * operator does after losing a disk. A workstation that notices sends again what it had sent, as a
 * person does from the banner; the server must have every write again at the end.
 *
 * A failure names its seed: `vitest run src/sync/syncSimulation.test.ts -t "seed 17:"` replays it.
 * `KENELAFIA_SYNC_SIM_RUNS` draws more seeds and `KENELAFIA_SYNC_SIM_FIRST` moves the first one.
 */

const SITE = 's1'
const BASE = 'http://sync.test'
const API = '/api/v1/sync'

const RUNS = Number(process.env.KENELAFIA_SYNC_SIM_RUNS ?? 100)
const FIRST = Number(process.env.KENELAFIA_SYNC_SIM_FIRST ?? 1)
const SEEDS = Array.from({ length: RUNS }, (_, i) => FIRST + i)

/** A loss the schedule caused, as opposed to a failure of the code under test. */
class Cut extends Error {
  override name = 'Cut'
}

type Kind = 'Patient' | 'Tariff'
const FIELDS: Record<Kind, readonly string[]> = {
  Patient: ['family', 'phone', 'occupation'],
  Tariff: ['label', 'priceXof', 'active'],
}

/** The workstation a request comes from, as the server reads it from its device token. */
function deviceOf(init: RequestInit | undefined): string {
  const bearer = new Headers(init?.headers).get('Authorization') ?? ''
  return bearer.replace(/^Bearer token-/, '')
}

interface Row {
  kind: EntityKind
  stored: StoredEntity
  seq: number
}

/** What the server's database holds: what a backup copies and a restore puts back. */
interface Stored {
  rows: Map<string, Row>
  received: Set<string>
  lastSeq: number
  clock: HlcState
  /** `site_sync_state.accepted_changes`. */
  accepted: number
  /** `devices.accepted_changes`, by workstation. */
  acceptedFrom: Map<string, number>
}

/** Merges with the real rules, numbers what it accepts, and answers like `sync/routes.ts`. */
class Server {
  private rows = new Map<string, Row>()
  private received = new Set<string>()
  private lastSeq = 0
  private clock: HlcState = HLC_ZERO
  private accepted = 0
  private acceptedFrom = new Map<string, number>()

  constructor(
    private readonly pageSize: number,
    private readonly now: () => number,
  ) {}

  answer(url: URL, init: RequestInit | undefined): Response {
    const path = url.pathname.slice(API.length)
    if (path === '/push' && init?.method === 'POST') {
      return Response.json(this.push(JSON.parse(String(init.body)) as PushChangesRequest))
    }
    if (path.startsWith('/entities/')) {
      return Response.json(
        this.entities(path.slice('/entities/'.length) as EntityKind, url.searchParams),
      )
    }
    if (path === '/summary') return Response.json(this.summary())
    if (path === '/purges') return Response.json({ purges: [], serverTime: this.time() })
    if (path === '/status') return Response.json(this.status(deviceOf(init)))
    // Access journal and counters: a server that does not offer them.
    return new Response(null, { status: 404 })
  }

  /** A backup: a copy of the database as it stands. */
  backup(): Stored {
    return structuredClone({
      rows: this.rows,
      received: this.received,
      lastSeq: this.lastSeq,
      clock: this.clock,
      accepted: this.accepted,
      acceptedFrom: this.acceptedFrom,
    })
  }

  /** The database is lost and put back from a backup: whatever it accepted since is gone. */
  restore(backup: Stored): void {
    const copy = structuredClone(backup)
    this.rows = copy.rows
    this.received = copy.received
    this.lastSeq = copy.lastSeq
    this.clock = copy.clock
    this.accepted = copy.accepted
    this.acceptedFrom = copy.acceptedFrom
  }

  record(id: string): StoredEntity['payload'] | undefined {
    return [...this.rows.values()].find((r) => r.stored.payload.id === id)?.stored.payload
  }

  private time(): string {
    return new Date(this.now()).toISOString()
  }

  /** `apply/push.ts`: a change already received keeps its first verdict. */
  private push(body: PushChangesRequest): PushChangesResponse {
    const results: ChangeResult[] = []
    const acked: string[] = []
    for (const change of body.changes) {
      if (this.received.has(change.changeId)) {
        results.push({ changeId: change.changeId, outcome: 'duplicate' })
        acked.push(change.changeId)
        continue
      }
      const key = `${change.entityType}:${change.entityId}`
      const existing = this.rows.get(key)?.stored ?? null
      const result = applyChange({ existing, change })
      // An edit of a record the server does not hold: nothing recorded, sent again later.
      if (result.outcome === 'review' && result.reason === 'update_without_base') {
        results.push({ changeId: change.changeId, outcome: 'deferred', reason: result.reason })
        continue
      }
      this.received.add(change.changeId)
      if (result.outcome === 'applied') {
        const stored = this.restamp(existing, result.next)
        // Migration 018: above the last number, and at least the clock.
        this.lastSeq = Math.max(this.lastSeq + 1, this.now())
        this.rows.set(key, { kind: change.entityType, stored, seq: this.lastSeq })
      }
      results.push({ changeId: change.changeId, outcome: result.outcome, reason: result.reason })
      if (outcomeToAck(result.outcome)) acked.push(change.changeId)
    }
    // `bumpAcceptedChanges`: what got a lasting verdict, for the facility and for the workstation.
    const fresh = results.filter((r) => r.outcome !== 'duplicate' && r.outcome !== 'deferred').length
    this.accepted += fresh
    this.acceptedFrom.set(body.deviceId, (this.acceptedFrom.get(body.deviceId) ?? 0) + fresh)
    return { acked, results, serverTime: this.time(), ...this.identity(body.deviceId) }
  }

  private identity(deviceId: string) {
    return {
      siteEpoch: 'epoch-1',
      acceptedChanges: this.accepted,
      deviceAcceptedChanges: this.acceptedFrom.get(deviceId) ?? 0,
    }
  }

  /** `getSyncStatus`: who the server is, for the workstation's identity check. */
  private status(deviceId: string): SyncStatusResponse {
    return {
      siteId: SITE,
      entityCounts: {},
      reviewCount: 0,
      lastSyncAt: null,
      serverTime: this.time(),
      ...this.identity(deviceId),
    }
  }

  /** `advanceWatermarkIfStalled`: a merge that did not move the clock is stamped above it. */
  private restamp(existing: StoredEntity | null, next: StoredEntity): StoredEntity {
    if (existing?.updatedAtHlc !== next.updatedAtHlc) return next
    this.clock = hlcReceive(this.clock, hlcFromString(existing.updatedAtHlc) ?? HLC_ZERO, this.now())
    const updatedAtHlc = hlcToString(this.clock, 'server')
    return { ...next, updatedAtHlc, payload: { ...next.payload, updatedAtHlc } }
  }

  /** The numbered pull, a few records a page so that a pull can be cut between two. */
  private entities(kind: EntityKind, params: URLSearchParams) {
    const since = params.get('sinceSeq')
    if (since === null) throw new Error('the simulation expects a numbered pull')
    const merged = params.get('merged') === '1'
    const limit = Math.min(Number(params.get('limit') ?? 500), this.pageSize)
    const page = [...this.rows.values()]
      .filter((r) => r.kind === kind && r.seq > Number(since))
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
    return {
      entities: page.map(({ stored }) =>
        merged ? mergedRecordForPull(kind, stored.payload) : stripSealedCleartext(kind, stored.payload),
      ),
      changeSeqs: Object.fromEntries(page.map((r) => [r.stored.payload.id, r.seq])),
      nextSinceSeq: page.length === limit ? page.at(-1)?.seq : undefined,
      merged: merged || undefined,
    }
  }

  private summary(): SyncSummaryResponse {
    const maxSeqByType: Partial<Record<EntityKind, number>> = {}
    const maxHlcByType: Partial<Record<EntityKind, string>> = {}
    for (const { kind, stored, seq } of this.rows.values()) {
      maxSeqByType[kind] = Math.max(maxSeqByType[kind] ?? 0, seq)
      const max = maxHlcByType[kind]
      if (!max || stored.updatedAtHlc > max) maxHlcByType[kind] = stored.updatedAtHlc
    }
    return { maxHlcByType, maxSeqByType, maxPurgeSeq: 0, serverTime: this.time() }
  }
}

interface Station {
  name: string
  db: KenelafiaDB
  repos: Repositories
  keyProvider: SessionKeyProvider
  ctx: WriteContext
  skewMs: number
  /** Set by a step that closes the tab: the next push reaches the network and never comes back. */
  hang?: { delivered: boolean; reached: () => void }
  release?: () => void
}

interface Written {
  hlc: string
  value: unknown
}

const opened: KenelafiaDB[] = []

afterEach(async () => {
  vi.useRealTimers()
  // A workstation started again holds two instances of one database: close both, then delete.
  const dbs = opened.splice(0)
  for (const db of dbs) db.close()
  for (const name of new Set(dbs.map((db) => db.name))) await Dexie.delete(name)
})

async function lastChange(db: KenelafiaDB) {
  return db.changeLog.orderBy(':id').last()
}

const tableOf = (db: KenelafiaDB, kind: Kind) => (kind === 'Patient' ? db.patients : db.tariffs)

/**
 * Runs one schedule; returns what differs from the record of writes, and the last steps. With
 * `restores`, the server is also backed up and restored from its backups.
 */
async function runScenario(
  seed: number,
  restores = false,
): Promise<{ faults: string[]; story: string }> {
  const random = mulberry32(seed)
  const chance = (p: number) => random() < p
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1))
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]

  let now = Date.UTC(2026, 0, 5, 8, 0, 0)
  const trace: string[] = []
  const say = (line: string) => trace.push(line)
  const story = () => `seed ${seed}, last steps:\n${trace.slice(-60).join('\n')}`

  const pageSize = int(1, 4)
  const server = new Server(pageSize, () => now)
  let cutRate = pick([0, 0.1, 0.25, 0.4])
  const dek = await importDek(generateDek())

  const stations: Station[] = Array.from({ length: int(2, 4) }, (_, i) => {
    const name = String.fromCharCode(97 + i)
    const db = openDb(`sync-sim-${seed}-${name}`)
    opened.push(db)
    const keyProvider = new SessionKeyProvider()
    keyProvider.setDek(dek)
    return {
      name,
      db,
      repos: makeRepositories(db, keyProvider),
      keyProvider,
      ctx: { siteId: SITE, deviceId: `dev-${name}`, userId: `user-${name}`, role: 'Physician' },
      skewMs: chance(0.3) ? 0 : int(-2 * 3600_000, 2 * 3600_000),
    }
  })
  say(
    `server pages of ${pageSize}, cut rate ${cutRate}, ` +
      stations.map((s) => `${s.name} ${s.skewMs} ms`).join(', '),
  )

  /** The workstation's own clock, while it acts. */
  const at = (st: Station) => vi.setSystemTime(now + st.skewMs)

  const fetchFor = (st: Station) =>
    (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const route = url.pathname.slice(API.length)
      const hang = st.hang
      if (hang && route === '/push') {
        st.hang = undefined
        if (hang.delivered) server.answer(url, init)
        hang.reached()
        return new Promise<Response>((_, reject) => {
          st.release = () => reject(new Cut('tab closed'))
        })
      }
      if (cutRate > 0 && chance(cutRate)) {
        const answerLost = chance(0.5)
        say(`  ${st.name} ${route}: ${answerLost ? 'answer' : 'request'} lost`)
        if (answerLost) server.answer(url, init)
        throw new Cut('network')
      }
      return server.answer(url, init)
    }) as typeof fetch

  const options = (st: Station) => ({
    baseUrl: BASE,
    token: `token-${st.ctx.deviceId}`,
    personSession: 'sim-session',
    siteId: SITE,
    fetchFn: fetchFor(st),
    keyProvider: st.keyProvider,
  })

  /**
   * A cut is part of the schedule, and so is a workstation that stops at a restored server; anything
   * else is a fault of the code under test.
   */
  const tolerate = async (work: Promise<unknown>): Promise<'diverged' | undefined> => {
    try {
      await work
    } catch (err) {
      if (err instanceof ServerDivergenceError) return 'diverged'
      if (!(err instanceof Cut)) throw new Error(`${story()}\n${String(err)}`, { cause: err })
    }
    return undefined
  }

  /** What the banner offers: the person sends again what the workstation had sent. */
  const resume = async (st: Station) => {
    say(`${st.name} sends again what it had sent`)
    await resumeAfterServerRollback(st.db, options(st))
  }

  const backups: Stored[] = []

  /**
   * A push or a pull on its own is a cycle cut short. In the application each one follows the
   * identity check at the top of `syncNow`: with restores, the step makes that check first.
   */
  const afterCheck = async <T>(st: Station, work: () => Promise<T>): Promise<T> => {
    if (restores) await assertServerIdentity(st.db, options(st))
    return work()
  }

  const records: { kind: Kind; id: string }[] = []
  const expected = new Map<string, Map<string, Written>>()
  let counter = 0

  const valuesFor = (kind: Kind, fields: readonly string[]) => {
    const n = ++counter
    const all: Record<string, unknown> =
      kind === 'Patient'
        ? { family: `Family${n}`, phone: `00${700000 + n}`, occupation: `trade ${n}` }
        : { label: `Act ${n}`, priceXof: 500 * n, active: chance(0.5) }
    return Object.fromEntries(fields.map((f) => [f, all[f]]))
  }

  /** Records what a write actually changed, at the stamp the workstation gave it. */
  const remember = async (st: Station, before: number | undefined, id: string, values: object) => {
    const entry = await lastChange(st.db)
    if (!entry || entry.seq === before) return
    if (entry.entityId !== id) throw new Error(`${story()}\nthe last change is not the write's`)
    const fields = expected.get(id) ?? new Map<string, Written>()
    expected.set(id, fields)
    for (const [field, value] of Object.entries(values)) {
      if (!entry.changedFields.includes(field)) continue
      const known = fields.get(field)
      if (!known || entry.hlc > known.hlc) fields.set(field, { hlc: entry.hlc, value })
    }
  }

  const create = async (st: Station) => {
    const kind: Kind = chance(0.6) ? 'Patient' : 'Tariff'
    const values = valuesFor(kind, FIELDS[kind])
    const before = (await lastChange(st.db))?.seq
    const { id } =
      kind === 'Patient'
        ? await st.repos.patients.create(
            {
              ...(values as { family: string; phone: string; occupation: string }),
              given: ['Awa'],
              gender: 'female',
              birthDate: '1990-01-01',
              birthDatePrecision: 'day',
              birthDateEstimated: false,
            },
            st.ctx,
          )
        : await st.repos.tariffs.create(
            {
              ...(values as { label: string; priceXof: number; active: boolean }),
              code: `ACT-${counter}`,
              category: 'consultation',
            },
            st.ctx,
          )
    records.push({ kind, id })
    await remember(st, before, id, values)
    say(`${st.name} creates ${kind} #${records.length - 1}`)
  }

  const edit = async (st: Station) => {
    const index = int(0, records.length - 1)
    const { kind, id } = records[index]
    if (!(await tableOf(st.db, kind).get(id))) {
      say(`${st.name} has not received #${index} yet`)
      return
    }
    const fields = FIELDS[kind].filter(() => chance(0.5))
    if (fields.length === 0) fields.push(pick(FIELDS[kind]))
    const values = valuesFor(kind, fields)
    const before = (await lastChange(st.db))?.seq
    if (kind === 'Patient') await st.repos.patients.update(id, values, st.ctx)
    else await st.repos.tariffs.update(id, values, st.ctx)
    await remember(st, before, id, values)
    say(`${st.name} edits #${index} ${fields.join(' ')}`)
  }

  /** The tab is closed after its push left: the answer never comes, and the next start recovers. */
  const closeDuringPush = async (st: Station) => {
    const delivered = chance(0.5)
    let reached!: () => void
    const atNetwork = new Promise<'hung'>((resolve) => {
      reached = () => resolve('hung')
    })
    st.hang = { delivered, reached }
    const flight = afterCheck(st, () => pushAll(st.db, SITE, st.ctx.deviceId, options(st))).then(
      () => 'done' as const,
      (err: unknown) => err,
    )
    const outcome = await Promise.race([atNetwork, flight])
    st.hang = undefined
    if (outcome !== 'hung') {
      const tolerated = outcome instanceof Cut || outcome instanceof ServerDivergenceError
      if (outcome !== 'done' && !tolerated) {
        throw new Error(`${story()}\n${String(outcome)}`, { cause: outcome })
      }
      say(`${st.name} closes its tab with nothing in flight`)
      return
    }
    st.db.close()
    // What the closed tab would have done once the answer failed now meets a closed database.
    st.release?.()
    await flight
    st.db = openDb(st.db.name)
    opened.push(st.db)
    st.repos = makeRepositories(st.db, st.keyProvider)
    const { requeued } = await recoverOutbox(st.db)
    say(
      `${st.name} closes its tab mid-push (${delivered ? 'server applied' : 'never sent'}), ${requeued} requeued`,
    )
  }

  vi.useFakeTimers({ toFake: ['Date'] })

  for (let step = int(25, 70); step > 0; step--) {
    now += int(1, 4000)
    const st = pick(stations)
    at(st)
    if (restores && random() < 0.08) {
      if (backups.length === 0 || chance(0.6)) {
        backups.push(server.backup())
        say(`the server is backed up (backup ${backups.length - 1})`)
      } else {
        const from = int(0, backups.length - 1)
        server.restore(backups[from])
        // Restoring takes a while: the server is down for at least a few minutes.
        now += int(3, 30) * 60_000
        // The backups taken after it belong to a history that no longer exists.
        backups.splice(from + 1)
        say(`the server loses its database and is restored from backup ${from}`)
      }
      continue
    }
    const roll = random()
    if (records.length === 0 || (roll < 0.1 && records.length < 8)) await create(st)
    else if (roll < 0.5) await edit(st)
    else if (roll < 0.72) {
      say(`${st.name} syncs`)
      if ((await tolerate(syncNow(st.db, SITE, st.ctx.deviceId, options(st)))) === 'diverged') {
        say(`${st.name} stops: the server went back`)
        if (chance(0.5)) await tolerate(resume(st))
      }
    } else if (roll < 0.82) {
      say(`${st.name} pushes`)
      await tolerate(afterCheck(st, () => pushAll(st.db, SITE, st.ctx.deviceId, options(st))))
    } else if (roll < 0.92) {
      say(`${st.name} pulls`)
      await tolerate(afterCheck(st, () => pullAll(st.db, options(st))))
    } else await closeDuringPush(st)
  }

  // The network heals: every workstation syncs, in turn, until a whole round moves nothing.
  cutRate = 0
  say('the network heals')
  for (let round = 1; ; round++) {
    if (round > 8) throw new Error(`${story()}\nstill moving after eight rounds`)
    let moved = 0
    for (const st of stations) {
      now += 10 * 60_000
      at(st)
      const cycle = () => syncNow(st.db, SITE, st.ctx.deviceId, options(st))
      const report = await cycle().catch(async (err: unknown) => {
        if (!(err instanceof ServerDivergenceError)) throw err
        say(`${st.name} stops: the server went back`)
        await resume(st)
        return cycle()
      })
      moved += report.push.pushed + report.pull.applied + report.pull.held
    }
    if (moved === 0) break
  }

  const faults: string[] = []
  for (const st of stations) {
    const divergence = await readDivergence(st.db)
    if (divergence) faults.push(`${st.name} still sees a ${divergence}`)
    const left = await st.db.changeLog
      .where('syncState')
      .anyOf(['pending', 'in-flight', 'error', 'review'])
      .toArray()
    for (const entry of left) {
      faults.push(`${st.name}: change ${entry.seq} on ${entry.entityType} left ${entry.syncState}`)
    }
  }
  for (const [index, { kind, id }] of records.entries()) {
    const fields = expected.get(id) ?? new Map<string, Written>()
    const onServer = server.record(id)
    if (!onServer) faults.push(`#${index} never reached the server`)
    for (const [field, { value }] of fields) {
      if (onServer && onServer[field] !== value) {
        faults.push(`server #${index}.${field}: ${String(onServer[field])}, expected ${String(value)}`)
      }
    }
    for (const st of stations) {
      if (!(await tableOf(st.db, kind).get(id))) {
        faults.push(`${st.name} lacks #${index}`)
        continue
      }
      const read = (kind === 'Patient'
        ? await st.repos.patients.get(id)
        : await st.repos.tariffs.get(id)) as unknown as Record<string, unknown>
      for (const [field, { value }] of fields) {
        if (read[field] !== value) {
          faults.push(`${st.name} #${index}.${field}: ${String(read[field])}, expected ${String(value)}`)
        }
      }
    }
  }
  return { faults, story: story() }
}

describe('synchronisation under a seeded schedule of writes, cuts and clocks', () => {
  it.each(SEEDS)('seed %i: every field ends with its latest write, everywhere', async (seed) => {
    const { faults, story } = await runScenario(seed)
    expect(faults, story).toEqual([])
  })
})

describe('the same, with the server restored from its backups', () => {
  it.each(SEEDS)('seed %i: no write is lost to a restore', async (seed) => {
    const { faults, story } = await runScenario(seed, true)
    expect(faults, story).toEqual([])
  })
})
