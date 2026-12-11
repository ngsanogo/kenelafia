import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import type { WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, isValidReadableId, type SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'

/**
 * Record numbers of one facility, issued on two workstations.
 *
 * The counter lives in each browser, scoped to the workstation's own block (led by the station
 * number the server gave it at first sign-in), so two offline workstations never land on the same
 * record number for the same facility and year.
 */
const SITE_ID = 'site-cdb'

let counter = 0
const opened: KenelafiaDB[] = []

async function workstation(
  stationNo: number | undefined,
): Promise<{ db: KenelafiaDB; repos: Repositories }> {
  const db = openDb(`test-record-numbers-${counter++}`)
  opened.push(db)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: SITE_ID,
    name: 'Cabinet',
    codePrefix: 'CDB',
    createdAt: '2026-01-01T00:00:00.000Z',
    enrolledBy: 'admin-1',
  }
  await db.singletons.put(site)
  await db.singletons.put({
    key: SINGLETON.device,
    deviceId: `device-${counter}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    stationNo,
  })
  return { db, repos: makeRepositories(db, kp) }
}

const ctx: WriteContext = { siteId: SITE_ID, deviceId: 'device-x', userId: 'desk-1', role: 'ItAdmin' }

function register(repos: Repositories, family: string): Promise<Patient> {
  return repos.patients.create(
    {
      family,
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T09:00:00.000Z'))
})

afterEach(async () => {
  vi.useRealTimers()
  for (const db of opened.splice(0)) {
    db.close()
    await Dexie.delete(db.name)
  }
})

describe('record numbers of a facility with several workstations', () => {
  it('two workstations registering offline never issue the same record number', async () => {
    const desk = await workstation(1)
    const room = await workstation(2)

    const atDesk = [await register(desk.repos, 'Konaté'), await register(desk.repos, 'Diallo')]
    const inRoom = [await register(room.repos, 'Kouyaté'), await register(room.repos, 'Traoré')]

    // Hand-computed: station n leads, then the workstation's own four-place count.
    expect(atDesk.map((p) => p.readableId.slice(0, -1))).toEqual(['CDB-2610001', 'CDB-2610002'])
    expect(inRoom.map((p) => p.readableId.slice(0, -1))).toEqual(['CDB-2620001', 'CDB-2620002'])
    for (const p of [...atDesk, ...inRoom]) expect(isValidReadableId(p.readableId)).toBe(true)
  })

  it('keeps counting after a peer’s patients arrive, without taking their numbers', async () => {
    const desk = await workstation(1)
    const room = await workstation(2)
    const peer = await register(desk.repos, 'Konaté')
    // What the pull writes: the peer's row, under its own number.
    const row = await desk.db.patients.get(peer.id)
    await room.db.patients.put(row!)

    const local = await register(room.repos, 'Kouyaté')

    expect(local.readableId).not.toBe(peer.readableId)
    expect(local.readableId.slice(0, -1)).toBe('CDB-2620001')
  })

  it('a workstation not yet numbered by the server keeps the facility-wide legacy counter', async () => {
    const solo = await workstation(undefined)
    const first = await register(solo.repos, 'Coulibaly')
    // The number every record carried before workstation series: still readable, still valid.
    expect(first.readableId.slice(0, -1)).toBe('CDB-260001')
    expect(isValidReadableId(first.readableId)).toBe(true)
  })
})
