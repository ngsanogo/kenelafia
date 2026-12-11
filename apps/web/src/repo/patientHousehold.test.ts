import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { buildPatientIndex } from './patientIndex'
import { mergePatients } from './patients'
import { householdHeadOf, householdHousing, listHouseholdMembers } from './patientHousehold'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { Draft, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'

/**
 * Household / foyer grouping, on sealed repositories (no key means nothing is encrypted and the
 * test proves nothing). `householdId` is an opaque shared key, so members are derived at read from
 * the in-memory index; merge is link-only, so an absorbed member drops out of the grouping.
 */

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin', // holds patient:merge
}

function draft(family: string, given: string[], over: Partial<Patient> = {}): Draft<Patient, never> {
  return {
    family,
    given,
    gender: 'female',
    birthDate: '1990-01-01',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    ...over,
  } as Draft<Patient, never>
}

beforeEach(async () => {
  dbName = `test-household-${counter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('listHouseholdMembers', () => {
  it('lists everyone sharing the household key, the head first', async () => {
    // Head sorts alphabetically after the member (Zeinab > Awa), so only head-rank — not the name
    // fallback — can put it first.
    const head = await repos.patients.create(
      draft('Traoré', ['Zeinab'], { householdId: 'h1', householdHead: true }),
      ctx,
    )
    const member = await repos.patients.create(draft('Traoré', ['Awa'], { householdId: 'h1' }), ctx)
    await repos.patients.create(draft('Koné', ['Bakary'], { householdId: 'h2' }), ctx) // other household
    await repos.patients.create(draft('Diallo', ['Fanta']), ctx) // no household

    const index = await buildPatientIndex(db, kp)
    const members = listHouseholdMembers(index, 'h1')
    expect(members.map((m) => m.id)).toEqual([head.id, member.id])
  })

  it('keeps deceased and inactive members in the roster (a foyer is a fact, not the active file)', async () => {
    // Reads index.all(), not listRecent: a moved-away spouse or deceased parent stays in the
    // household.
    const head = await repos.patients.create(
      draft('Traoré', ['Awa'], { householdId: 'h1', householdHead: true }),
      ctx,
    )
    const movedAway = await repos.patients.create(
      draft('Traoré', ['Modibo'], { householdId: 'h1', active: false }),
      ctx,
    )
    const deceased = await repos.patients.create(
      draft('Traoré', ['Salif'], { householdId: 'h1', deceasedBoolean: true }),
      ctx,
    )
    const index = await buildPatientIndex(db, kp)
    expect(new Set(listHouseholdMembers(index, 'h1').map((m) => m.id))).toEqual(
      new Set([head.id, movedAway.id, deceased.id]),
    )
  })

  it('is empty for a blank or unknown household key', async () => {
    await repos.patients.create(draft('Traoré', ['Awa'], { householdId: 'h1' }), ctx)
    const index = await buildPatientIndex(db, kp)
    expect(listHouseholdMembers(index, '  ')).toEqual([])
    expect(listHouseholdMembers(index, 'nope')).toEqual([])
  })

  /**
   * Merge is link-only: the survivor keeps its own household; the absorbed member's key freezes
   * on the tombstone, so it drops out of the grouping.
   */
  it('drops a member absorbed by a merge, never repointing the group', async () => {
    const staying = await repos.patients.create(
      draft('Traoré', ['Awa'], { householdId: 'h1', householdHead: true }),
      ctx,
    )
    const duplicate = await repos.patients.create(
      draft('Traoré', ['Modibo'], { householdId: 'h1' }),
      ctx,
    )
    const survivor = await repos.patients.create(draft('Traoré', ['Modibo']), ctx) // no household
    await mergePatients(db, repos, survivor.id, duplicate.id, ctx)

    const index = await buildPatientIndex(db, kp)
    // The duplicate is tombstoned (gone from the active index); the survivor kept its own empty
    // household, so only the staying head remains in h1.
    expect(listHouseholdMembers(index, 'h1').map((m) => m.id)).toEqual([staying.id])
  })
})

describe('householdHeadOf', () => {
  it('returns the designated head, or undefined when none is flagged', async () => {
    const head = await repos.patients.create(
      draft('Traoré', ['Awa'], { householdId: 'h1', householdHead: true }),
      ctx,
    )
    await repos.patients.create(draft('Traoré', ['Modibo'], { householdId: 'h1' }), ctx)
    const index = await buildPatientIndex(db, kp)

    expect(householdHeadOf(listHouseholdMembers(index, 'h1'))?.id).toBe(head.id)

    await repos.patients.create(draft('Koné', ['Bakary'], { householdId: 'h2' }), ctx)
    const index2 = await buildPatientIndex(db, kp)
    expect(householdHeadOf(listHouseholdMembers(index2, 'h2'))).toBeUndefined()
  })

  it('tie-breaks two flagged heads on earliest createdAt, then id (never the write layer)', () => {
    const mk = (id: string, createdAt: string, householdHead: boolean): Patient =>
      ({ id, createdAt, householdHead }) as unknown as Patient
    // Earliest createdAt wins even though its id sorts last ('zzz' > 'aaa'), so an inverted
    // comparator or an id-only sort would be caught, not just non-determinism.
    const early = mk('zzz', '2026-01-01T00:00:00.000Z', true)
    const late = mk('aaa', '2026-02-01T00:00:00.000Z', true)
    expect(householdHeadOf([late, early])?.id).toBe('zzz')
    // A createdAt tie falls to the smaller id.
    expect(
      householdHeadOf([
        mk('bbb', '2026-01-01T00:00:00.000Z', true),
        mk('aaa', '2026-01-01T00:00:00.000Z', true),
      ])?.id,
    ).toBe('aaa')
    // A member not flagged as head is never chosen.
    expect(householdHeadOf([mk('x', '2026-01-01T00:00:00.000Z', false)])).toBeUndefined()
  })
})

describe('household fields at rest', () => {
  it('seal householdId / householdHead / active — never cleartext on the stored row', async () => {
    const created = await repos.patients.create(
      draft('Traoré', ['Awa'], { householdId: 'secret-house-42', householdHead: true, active: false }),
      ctx,
    )

    // The raw row, straight out of Dexie — no hydration, no repository.
    const row = await db.patients.get(created.id)
    expect(row?.enc).toBeDefined()
    expect(row?.householdId).toBeUndefined()
    expect(row?.householdHead).toBeUndefined()
    expect(row?.active).toBeUndefined()
    expect(JSON.stringify(row)).not.toContain('secret-house-42')

    // Hydrated under the key, the fields come back intact.
    const read = await repos.patients.get(created.id)
    expect(read?.householdId).toBe('secret-house-42')
    expect(read?.householdHead).toBe(true)
    expect(read?.active).toBe(false)
  })
})

describe('household dwelling (§7.3 / #282)', () => {
  it('seals the dwelling (GPS is PHI) and resolves it from the head', async () => {
    const head = await repos.patients.create(
      draft('Traoré', ['Awa'], {
        householdId: 'h1',
        householdHead: true,
        housing: {
          latitude: 12.6392,
          longitude: -8.0029,
          wallMaterial: 'concrete',
          waterAccess: 'onsite',
        },
      }),
      ctx,
    )
    await repos.patients.create(draft('Traoré', ['Modibo'], { householdId: 'h1' }), ctx)

    // The GPS coordinate locates a home — it must not sit in cleartext on the raw Dexie row.
    const row = await db.patients.get(head.id)
    expect(row?.enc).toBeDefined()
    expect(row?.housing).toBeUndefined()
    expect(JSON.stringify(row)).not.toContain('12.6392')

    const index = await buildPatientIndex(db, kp)
    expect(householdHousing(listHouseholdMembers(index, 'h1'))).toEqual({
      latitude: 12.6392,
      longitude: -8.0029,
      wallMaterial: 'concrete',
      waterAccess: 'onsite',
    })
  })

  it('resolves to undefined when the head records no dwelling (backward-compatible)', async () => {
    await repos.patients.create(
      draft('Traoré', ['Awa'], { householdId: 'h1', householdHead: true }),
      ctx,
    )
    const index = await buildPatientIndex(db, kp)
    expect(householdHousing(listHouseholdMembers(index, 'h1'))).toBeUndefined()
  })

  it('anchors the dwelling on the head, not on a non-head member', async () => {
    // Head has no dwelling; a plain member does — the household dwelling is only the head's.
    await repos.patients.create(
      draft('Traoré', ['Awa'], { householdId: 'h1', householdHead: true }),
      ctx,
    )
    await repos.patients.create(
      draft('Traoré', ['Modibo'], { householdId: 'h1', housing: { latitude: 1, longitude: 2 } }),
      ctx,
    )
    const index = await buildPatientIndex(db, kp)
    expect(householdHousing(listHouseholdMembers(index, 'h1'))).toBeUndefined()
  })
})
