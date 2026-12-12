import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { completeDelivery, openLabor } from './deliveries'
import {
  EmptyPartogramEntryError,
  PartogramOnClosedDeliveryError,
  UnknownPartogramConceptError,
  ensureLaborEncounter,
  groupPartogramEntries,
  listPartogramObservations,
  recordPartogramEntry,
  withdrawPartogramEntry,
} from './partogram'
import { LABOR_ENCOUNTER_TYPE } from './clinical'
import { recordObservation, saveObservation } from './clinical'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  db = openDb(`test-partogram-${dbCounter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Maternité',
    codePrefix: 'MAT',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  })
  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Aïssata'],
      gender: 'female',
      birthDate: '1994-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})

afterEach(async () => {
  db.close()
  await db.delete()
})

describe('partogram repository', () => {
  it('creates a labour encounter on first partogram entry and appends each concept', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    expect(labor.encounterId).toBeUndefined()

    const { delivery, observations } = await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: '2026-07-04T10:00:00',
        values: [
          { conceptCode: 'dilatation-cervicale', value: 4 },
          { conceptCode: 'rythme-cardiaque-foetal', value: 140 },
          { conceptCode: 'liquide-amniotique', value: 'CLAIR' },
        ],
      },
      ctx,
    )

    expect(delivery.encounterId).toBeTruthy()
    const enc = await repos.encounters.get(delivery.encounterId!)
    expect(enc?.type.coding.some((c) => c.code === LABOR_ENCOUNTER_TYPE.code)).toBe(true)
    expect(enc?.status).toBe('in-progress')
    expect(observations).toHaveLength(3)

    // A second moment appends (same concept, new row), so the series keeps both dilations.
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: '2026-07-04T10:30:00',
        values: [{ conceptCode: 'dilatation-cervicale', value: 5 }],
      },
      ctx,
    )
    const listed = await listPartogramObservations(db, repos, delivery)
    expect(listed.map((o) => o.value)).toEqual([4, 140, 'CLAIR', 5])
    const rows = groupPartogramEntries(listed)
    expect(rows).toHaveLength(2)
    expect(rows[0].byCode['dilatation-cervicale']?.value).toBe(4)
    expect(rows[1].byCode['dilatation-cervicale']?.value).toBe(5)
  })

  it('shows both values of a measure taken twice at one time', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    for (const value of [4, 6]) {
      await recordPartogramEntry(
        db,
        repos,
        {
          deliveryId: labor.id,
          effectiveDateTime: '2026-07-04T10:00:00',
          values: [{ conceptCode: 'dilatation-cervicale', value }],
        },
        ctx,
      )
    }
    const opened = (await repos.deliveries.get(labor.id))!
    const rows = groupPartogramEntries(await listPartogramObservations(db, repos, opened))
    expect(rows.map((r) => r.byCode['dilatation-cervicale'].value).sort()).toEqual([4, 6])
  })

  it('withdraws one recording, whole, and keeps its rows under a deletion mark', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    const at = (effectiveDateTime: string, dilation: number) =>
      recordPartogramEntry(
        db,
        repos,
        {
          deliveryId: labor.id,
          effectiveDateTime,
          values: [
            { conceptCode: 'dilatation-cervicale', value: dilation },
            { conceptCode: 'rythme-cardiaque-foetal', value: 140 },
          ],
        },
        ctx,
      )
    const { delivery } = await at('2026-07-04T10:00:00', 4)
    const wrong = (await at('2026-07-04T11:00:00', 9)).observations.map((o) => o.id)
    const elsewhere = await recordObservation(
      db,
      repos,
      {
        encounterId: delivery.encounterId!,
        patientId,
        conceptCode: 'poids',
        value: 70,
        effectiveDateTime: '2026-07-04T11:00:00',
      },
      ctx,
    )

    const input = { deliveryId: labor.id, observationIds: [...wrong, elsewhere.id] }
    await withdrawPartogramEntry(db, repos, input, ctx)
    await withdrawPartogramEntry(db, repos, input, ctx)

    expect((await listPartogramObservations(db, repos, delivery)).map((o) => o.value)).toEqual([4, 140])
    for (const id of wrong)
      expect((await repos.observations.getIncludingDeleted(id))?.deletedAt).toBeTruthy()
    // Only what the partogram shows is withdrawn from it.
    expect(await repos.observations.get(elsewhere.id)).toBeTruthy()

    await completeDelivery(db, repos, labor.id, { births: [{ order: 1, outcome: 'live-birth' }] }, ctx)
    await expect(withdrawPartogramEntry(db, repos, input, ctx)).rejects.toBeInstanceOf(
      PartogramOnClosedDeliveryError,
    )
  })

  it('refuses an empty entry and a non-partogram concept', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    await expect(
      recordPartogramEntry(db, repos, { deliveryId: labor.id, values: [] }, ctx),
    ).rejects.toBeInstanceOf(EmptyPartogramEntryError)
    await expect(
      recordPartogramEntry(
        db,
        repos,
        { deliveryId: labor.id, values: [{ conceptCode: 'poids', value: 60 }] },
        ctx,
      ),
    ).rejects.toBeInstanceOf(UnknownPartogramConceptError)
  })

  it('refuses writing after the birth is recorded', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: '2026-07-04T11:00:00',
        values: [{ conceptCode: 'dilatation-cervicale', value: 6 }],
      },
      ctx,
    )
    const closed = await completeDelivery(
      db,
      repos,
      labor.id,
      { births: [{ order: 1, outcome: 'live-birth' }] },
      ctx,
    )
    await expect(
      recordPartogramEntry(
        db,
        repos,
        {
          deliveryId: labor.id,
          values: [{ conceptCode: 'dilatation-cervicale', value: 7 }],
        },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PartogramOnClosedDeliveryError)

    // Completing finishes the labour encounter; history remains listable.
    const enc = await repos.encounters.get(closed.encounterId!)
    expect(enc?.status).toBe('finished')
    expect(await listPartogramObservations(db, repos, closed)).toHaveLength(1)
  })

  it('does not let saveObservation collapse two dilations into one', async () => {
    // Pins that the partogram path keeps using recordObservation, not saveObservation (which
    // would upsert and collapse the series to one entry).
    const labor = await openLabor(db, repos, { patientId }, ctx)
    const { delivery } = await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: '2026-07-04T12:00:00',
        values: [{ conceptCode: 'dilatation-cervicale', value: 3 }],
      },
      ctx,
    )
    await saveObservation(
      db,
      repos,
      {
        encounterId: delivery.encounterId!,
        patientId,
        conceptCode: 'dilatation-cervicale',
        value: 8,
        effectiveDateTime: '2026-07-04T12:30:00',
      },
      ctx,
    )
    const afterUpsert = await listPartogramObservations(db, repos, delivery)
    expect(afterUpsert).toHaveLength(1)
    expect(afterUpsert[0].value).toBe(8)

    // The real append path still grows the series when used correctly after ensure.
    await ensureLaborEncounter(db, repos, labor.id, ctx)
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: '2026-07-04T13:00:00',
        values: [{ conceptCode: 'dilatation-cervicale', value: 9 }],
      },
      ctx,
    )
    expect(await listPartogramObservations(db, repos, delivery)).toHaveLength(2)
  })
})

/**
 * The labour's encounter and its link on the delivery are two writes. A cut between them left an
 * encounter nobody could reach, and the next entry made another; two midwives recording a first
 * entry on two workstations before they synced each made their own, and the link kept one, so the
 * other's entries were missing from the partogram.
 */
describe('the labour’s one encounter', () => {
  const entry = (deliveryId: string, value: number) => ({
    deliveryId,
    effectiveDateTime: '2026-07-04T10:00:00',
    values: [{ conceptCode: 'dilatation-cervicale', value }],
  })
  const labourEncounters = async () =>
    (await repos.encounters.listActive()).filter(
      (e) =>
        e.patientId === patientId && e.type.coding.some((c) => c.code === LABOR_ENCOUNTER_TYPE.code),
    )

  it('is made once when the first entry is recorded again after a cut', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    const cut = vi.spyOn(repos.deliveries, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(recordPartogramEntry(db, repos, entry(labor.id, 4), ctx)).rejects.toThrow('power cut')
    cut.mockRestore()

    const { delivery } = await recordPartogramEntry(db, repos, entry(labor.id, 4), ctx)
    expect((await labourEncounters()).map((e) => e.id)).toEqual([delivery.encounterId])
  })

  it('is the same on two workstations that each record a first entry before they sync', async () => {
    const labor = await openLabor(db, repos, { patientId }, ctx)
    const otherDb = openDb(`test-partogram-other-${dbCounter++}`)
    try {
      const kp = new SessionKeyProvider()
      kp.setDek(await importDek(generateDek()))
      const other = makeRepositories(otherDb, kp)
      const otherCtx = { ...ctx, deviceId: 'device-2' }
      await other.deliveries.create(
        { id: labor.id, patientId, status: 'in-labor', laborOnsetAt: labor.laborOnsetAt },
        otherCtx,
      )

      const here = await ensureLaborEncounter(db, repos, labor.id, ctx)
      const there = await ensureLaborEncounter(otherDb, other, labor.id, otherCtx)
      expect(there.encounterId).toBe(here.encounterId)
    } finally {
      otherDb.close()
      await otherDb.delete()
    }
  })
})
