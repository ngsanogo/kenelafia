import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { WireChange } from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { requirePayloadKeyring } from '../config.js'
import { applyPushBatch } from './apply.js'
import { loadEntitiesBatch } from './apply/load.js'
import { pullEntityRowsBySeq } from './service.js'
import { accountUsername, bootSyncApiFixture, seedFacilityAccount } from './testHelpers.js'

/**
 * Twins registered on two workstations: each one writes the delivery's births with its own baby's
 * link. Whatever order the two reach the server in, the delivery keeps both links, and a workstation
 * that already holds the record receives it again.
 */
describe('twins registered on two workstations', () => {
  let pool: pg.Pool
  const siteId = `test-site-${randomUUID().slice(0, 8)}`
  const deviceA = randomUUID()
  const deviceB = randomUUID()
  const author = randomUUID()

  beforeAll(async () => {
    pool = (await bootSyncApiFixture({ siteId, deviceId: deviceA })).pool
    await seedFacilityAccount(pool, siteId, author, 'Physician', 'Dr Twins')
    await push(deviceA, {
      ...change('User', author, at(90, deviceA), deviceA, {
        name: 'Dr Twins',
        role: 'Physician',
        username: accountUsername(author),
      }),
      category: 'system',
    })
  })

  afterAll(async () => {
    await pool?.end()
  })

  const at = (second: number, device: string) =>
    `${String(second).padStart(15, '0')}:00001:${device.slice(0, 8)}`

  const born = (order: number, newbornPatientId?: string) => ({
    order,
    outcome: 'live-birth',
    sex: order === 1 ? 'female' : 'male',
    ...(newbornPatientId ? { newbornPatientId } : {}),
  })

  function change(
    entityType: 'User' | 'Delivery',
    entityId: string,
    hlc: string,
    deviceId: string,
    patch: Record<string, unknown>,
    op: 'create' | 'update' = 'create',
  ): WireChange {
    const fields = Object.keys(patch)
    return {
      changeId: randomUUID(),
      entityType,
      entityId,
      category: 'clinical',
      op,
      version: op === 'create' ? 1 : 2,
      baseVersion: op === 'create' ? null : 1,
      hlc,
      deviceId,
      siteId,
      authorId: author,
      wallClock: '2026-07-05T12:00:00Z',
      changedFields: fields,
      patch: {
        id: entityId,
        kind: entityType,
        siteId,
        version: op === 'create' ? 1 : 2,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        ...patch,
        fieldMeta: Object.fromEntries(fields.map((f) => [f, { hlc, deviceId }])),
      },
    }
  }

  async function push(deviceId: string, ...changes: WireChange[]): Promise<string[]> {
    const result = await withTenant(pool, siteId, (client) =>
      applyPushBatch(client, siteId, deviceId, { siteId, deviceId, changes }, 'Physician', null),
    )
    return result.results.map((r) => (r.reason ? `${r.outcome}: ${r.reason}` : r.outcome))
  }

  const deliveriesAfter = (seq: number) => pullEntityRowsBySeq(pool, siteId, 'Delivery', seq, 500)

  /** The delivery as the server holds it, decrypted. */
  async function stored(id: string) {
    const rows = await withTenant(pool, siteId, (client) =>
      loadEntitiesBatch(
        client,
        siteId,
        [{ entityType: 'Delivery', entityId: id }],
        requirePayloadKeyring(),
      ),
    )
    return rows.get(`Delivery:${id}`)
  }

  /** A delivery of twins, both born alive, neither registered yet; and the cursor of a workstation that has it. */
  async function twinsDelivered(): Promise<{ id: string; cursor: number }> {
    const id = randomUUID()
    const patientId = randomUUID()
    expect(
      await push(
        deviceA,
        change('Delivery', id, at(100, deviceA), deviceA, {
          patientId,
          status: 'completed',
          deliveredAt: '2026-07-05T10:00:00Z',
          births: [born(1), born(2)],
        }),
      ),
    ).toEqual(['applied'])
    const rows = await deliveriesAfter(0)
    return { id, cursor: Number(rows.at(-1)?.change_seq) }
  }

  /** Each workstation sends the births as it holds them, with its own baby's link. */
  const registration = (id: string, device: string, second: number, births: unknown[]) =>
    change('Delivery', id, at(second, device), device, { births }, 'update')

  it('keeps both links when the second registration reaches the server last', async () => {
    const { id, cursor } = await twinsDelivered()
    expect(await push(deviceA, registration(id, deviceA, 200, [born(1, 'baby-1'), born(2)]))).toEqual([
      'applied',
    ])
    expect(await push(deviceB, registration(id, deviceB, 210, [born(1), born(2, 'baby-2')]))).toEqual([
      'applied',
    ])

    expect((await deliveriesAfter(cursor)).map((r) => r.id)).toContain(id)
    expect((await stored(id))?.payload.births).toEqual([born(1, 'baby-1'), born(2, 'baby-2')])
  })

  it('keeps both links when the first registration reaches the server last', async () => {
    const { id } = await twinsDelivered()
    expect(await push(deviceB, registration(id, deviceB, 210, [born(1), born(2, 'baby-2')]))).toEqual([
      'applied',
    ])
    const upToDate = Number((await deliveriesAfter(0)).at(-1)?.change_seq)

    // Written before the other, sent after it: an older clock than the record already holds.
    expect(await push(deviceA, registration(id, deviceA, 200, [born(1, 'baby-1'), born(2)]))).toEqual([
      'applied',
    ])

    // Workstation B, which holds the record already, receives it again.
    expect((await deliveriesAfter(upToDate)).map((r) => r.id)).toEqual([id])
    const now = await stored(id)
    expect(now?.payload.births).toEqual([born(1, 'baby-1'), born(2, 'baby-2')])
    // Above the clock B holds, or B would keep its copy without the first link.
    expect(String(now?.updatedAtHlc) > at(210, deviceB)).toBe(true)
  })
})
