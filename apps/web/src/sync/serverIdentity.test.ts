/**
 * `resumeAfterServerRollback`: re-push acked changes and re-pull after restore; refuses a different
 * server. IndexedDB is real; `/sync/status` is mocked.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import type { ServerIdentity, SyncState } from '@kenelafia/api-contract'
import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import {
  SINGLETON,
  type SyncPullSingleton,
  type SyncServerIdentitySingleton,
} from '@kenelafia/domain/identity'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import {
  assertServerIdentity,
  NoServerRollbackError,
  readDivergence,
  recordPushedIdentity,
  resumeAfterServerRollback,
  ServerDivergenceError,
} from './serverIdentity'

const EPOCH = 'epoch-site-1'
/** What this workstation saw the server accept before the restore. */
const ACCEPTED_BEFORE = 120

let counter = 0
let db: KenelafiaDB

beforeEach(() => {
  db = openDb(`test-server-rollback-${counter++}`)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(db.name)
})

/** The server as its `/sync/status` answers. */
const serverReporting = (identity: ServerIdentity) => ({
  baseUrl: 'http://127.0.0.1:9',
  token: 'device-token',
  fetchFn: async () => new Response(JSON.stringify(identity), { status: 200 }),
})

const restoredServer = serverReporting({ siteEpoch: EPOCH, acceptedChanges: 90 })

async function rememberVerdict(verdict: SyncServerIdentitySingleton['verdict']): Promise<void> {
  await db.singletons.put({
    key: SINGLETON.syncServerIdentity,
    siteEpoch: EPOCH,
    maxAcceptedChanges: ACCEPTED_BEFORE,
    verdict,
  } satisfies SyncServerIdentitySingleton)
}

let changeNo = 0
async function logChange(syncState: SyncState): Promise<number> {
  const n = changeNo++
  return db.changeLog.add({
    changeId: `change-${n}`,
    entityType: 'Patient',
    entityId: `patient-${n}`,
    category: 'demographic',
    op: 'update',
    version: 2,
    baseVersion: 1,
    hlc: `0000000000${n}:00000:device-1`,
    deviceId: 'device-1',
    siteId: 'site-1',
    authorId: 'user-1',
    wallClock: new Date().toISOString(),
    changedFields: ['phone'],
    syncState,
    attemptCount: 0,
  } satisfies ChangeLogEntry)
}

const stateOf = async (seq: number) => (await db.changeLog.get(seq))?.syncState

describe('resuming after a server restored from a backup', () => {
  it('sends again every change the server had accepted, and only those', async () => {
    await rememberVerdict('rollback')
    const accepted = [await logChange('acked'), await logChange('acked')]
    const parked = await logChange('review')

    const { resent } = await resumeAfterServerRollback(db, restoredServer)

    expect(resent).toBe(2)
    expect(await Promise.all(accepted.map(stateOf))).toEqual(['pending', 'pending'])
    expect(await stateOf(parked)).toBe('review')
  })

  it('pulls everything again: every cursor is past what the restored server holds', async () => {
    await rememberVerdict('rollback')
    await db.singletons.put({
      key: SINGLETON.syncPull,
      cursors: { Patient: '00000000099:00000:server' },
      purgeSeq: 40,
    } satisfies SyncPullSingleton)

    await resumeAfterServerRollback(db, restoredServer)

    expect(await db.singletons.get(SINGLETON.syncPull)).toBeUndefined()
  })

  it('trusts the restored server from then on, at its own count', async () => {
    await rememberVerdict('rollback')

    await resumeAfterServerRollback(db, restoredServer)

    expect(await readDivergence(db)).toBeNull()
    expect(await db.singletons.get(SINGLETON.syncServerIdentity)).toMatchObject({
      siteEpoch: EPOCH,
      maxAcceptedChanges: 90,
      verdict: 'ok',
    })
  })

  it('refuses a server that is another one, and sends nothing to it', async () => {
    await rememberVerdict('rollback')
    const accepted = await logChange('acked')

    const resuming = resumeAfterServerRollback(
      db,
      serverReporting({ siteEpoch: 'epoch-of-a-new-install', acceptedChanges: 3 }),
    )

    await expect(resuming).rejects.toBeInstanceOf(NoServerRollbackError)
    expect(await stateOf(accepted)).toBe('acked')
    expect(await readDivergence(db)).toBe('rollback')
  })

  it('refuses when this workstation recorded no rollback', async () => {
    await rememberVerdict('replaced')
    const accepted = await logChange('acked')

    await expect(resumeAfterServerRollback(db, restoredServer)).rejects.toBeInstanceOf(
      NoServerRollbackError,
    )
    expect(await stateOf(accepted)).toBe('acked')
  })
})

describe('a recorded rollback stays until the changes are sent back (ADR 0020)', () => {
  it('is kept when colleagues have pushed the counts back above the marks', async () => {
    await rememberVerdict('rollback')

    const check = assertServerIdentity(
      db,
      serverReporting({ siteEpoch: EPOCH, acceptedChanges: ACCEPTED_BEFORE + 30 }),
    )

    await expect(check).rejects.toBeInstanceOf(ServerDivergenceError)
    expect(await readDivergence(db)).toBe('rollback')
  })

  it('stops the cycle when the server cannot be asked', async () => {
    await rememberVerdict('rollback')
    const unreachable = {
      baseUrl: 'http://127.0.0.1:9',
      token: 'device-token',
      fetchFn: async () => new Response(null, { status: 503 }),
    }

    await expect(assertServerIdentity(db, unreachable)).rejects.toBeInstanceOf(ServerDivergenceError)
  })

  it('resumes against the same server, whatever its counts say now', async () => {
    await rememberVerdict('rollback')
    const accepted = await logChange('acked')

    const { resent } = await resumeAfterServerRollback(
      db,
      serverReporting({ siteEpoch: EPOCH, acceptedChanges: ACCEPTED_BEFORE + 30 }),
    )

    expect(resent).toBe(1)
    expect(await stateOf(accepted)).toBe('pending')
    expect(await readDivergence(db)).toBeNull()
  })
})

describe('what a push answered', () => {
  const answered = (own: number, all = ACCEPTED_BEFORE) => ({
    siteEpoch: EPOCH,
    acceptedChanges: all,
    deviceAcceptedChanges: own,
  })

  it('raises the marks to the counts that include the pushed changes', async () => {
    await rememberVerdict('ok')

    await recordPushedIdentity(db, answered(12, ACCEPTED_BEFORE + 3))

    expect(await db.singletons.get(SINGLETON.syncServerIdentity)).toMatchObject({
      maxAcceptedChanges: ACCEPTED_BEFORE + 3,
      maxDeviceAcceptedChanges: 12,
      verdict: 'ok',
    })
  })

  it('records a rollback when the answer falls below this workstation’s own mark', async () => {
    await db.singletons.put({
      key: SINGLETON.syncServerIdentity,
      siteEpoch: EPOCH,
      maxAcceptedChanges: ACCEPTED_BEFORE,
      maxDeviceAcceptedChanges: 12,
      verdict: 'ok',
    } satisfies SyncServerIdentitySingleton)

    await recordPushedIdentity(db, answered(5))

    expect(await readDivergence(db)).toBe('rollback')
  })

  it('leaves a recorded divergence, and an answer without counts, as they were', async () => {
    await rememberVerdict('rollback')
    const before = await db.singletons.get(SINGLETON.syncServerIdentity)

    await recordPushedIdentity(db, answered(50, ACCEPTED_BEFORE + 50))
    await recordPushedIdentity(db, {})

    expect(await db.singletons.get(SINGLETON.syncServerIdentity)).toEqual(before)
  })
})
