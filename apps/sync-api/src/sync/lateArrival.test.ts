import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
 * A workstation that was offline sends what it wrote hours ago. Its clock is older than what the
 * other workstations have already pulled, and they ask only for what is newer: they must still
 * receive it.
 */
describe('a change that reaches the server late', () => {
  let pool: pg.Pool
  const siteId = `test-site-${randomUUID().slice(0, 8)}`
  const onlineDevice = randomUUID()
  const author = randomUUID()

  beforeAll(async () => {
    pool = (await bootSyncApiFixture({ siteId, deviceId: onlineDevice })).pool
    await seedFacilityAccount(pool, siteId, author, 'Physician', 'Dr Late')
    await push(
      change('User', author, at(90, onlineDevice), {
        name: 'Dr Late',
        role: 'Physician',
        username: accountUsername(author),
      }),
    )
  })

  afterAll(async () => {
    await pool?.end()
  })

  const at = (second: number, device: string) =>
    `${String(second).padStart(15, '0')}:00001:${device.slice(0, 8)}`

  function change(
    entityType: 'User' | 'Patient',
    entityId: string,
    hlc: string,
    patch: Record<string, unknown>,
    op: 'create' | 'update' = 'create',
  ): WireChange {
    return {
      changeId: randomUUID(),
      entityType,
      entityId,
      category: entityType === 'User' ? 'system' : 'demographic',
      op,
      version: op === 'create' ? 1 : 2,
      baseVersion: op === 'create' ? null : 1,
      hlc,
      deviceId: onlineDevice,
      siteId,
      authorId: author,
      wallClock: '2026-07-05T12:00:00Z',
      changedFields: Object.keys(patch),
      patch: {
        id: entityId,
        kind: entityType,
        siteId,
        version: op === 'create' ? 1 : 2,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        ...patch,
      },
    }
  }

  async function push(...changes: WireChange[]): Promise<string[]> {
    const result = await withTenant(pool, siteId, (client) =>
      applyPushBatch(
        client,
        siteId,
        onlineDevice,
        { siteId, deviceId: onlineDevice, changes },
        'Physician',
        null,
      ),
    )
    return result.results.map((r) => (r.reason ? `${r.outcome}: ${r.reason}` : r.outcome))
  }

  const patientsAfter = (seq: number) => pullEntityRowsBySeq(pool, siteId, 'Patient', seq, 500)

  /** What a workstation that has received everything holds as its cursor. */
  async function upToDate(): Promise<number> {
    return Number((await patientsAfter(0)).at(-1)?.change_seq ?? 0)
  }

  it('reaches a workstation that has already pulled something newer', async () => {
    const recent = change('Patient', randomUUID(), at(1300, onlineDevice), { family: 'Recent' })
    expect(await push(recent)).toEqual(['applied'])
    const cursor = await upToDate()
    expect(await patientsAfter(cursor)).toEqual([])

    const late = change('Patient', randomUUID(), at(1200, 'offline0'), { family: 'Late' })
    expect(await push(late)).toEqual(['applied'])
    expect((await patientsAfter(cursor)).map((r) => r.id)).toEqual([late.entityId])
  })

  it('serves a record again after each accepted change, at its last place only', async () => {
    const id = randomUUID()
    await push(change('Patient', id, at(1400, onlineDevice), { family: 'First' }))
    const cursor = await upToDate()
    const other = change('Patient', randomUUID(), at(1401, onlineDevice), { family: 'Other' })
    await push(other)
    await push(change('Patient', id, at(1402, onlineDevice), { family: 'Second' }, 'update'))

    expect((await patientsAfter(cursor)).map((r) => r.id)).toEqual([other.entityId, id])
  })

  /** A number sorted as text puts 10 before 9: a page boundary there would skip records for good. */
  it('serves changes in the order of their numbers, page after page', async () => {
    const start = await upToDate()
    const pushed: string[] = []
    for (let i = 0; i < 25; i += 1) {
      const next = change('Patient', randomUUID(), at(1600 + i, onlineDevice), { family: 'Page' })
      await push(next)
      pushed.push(next.entityId)
    }

    const received: string[] = []
    let cursor = start
    for (;;) {
      const page = await pullEntityRowsBySeq(pool, siteId, 'Patient', cursor, 4)
      if (page.length === 0) break
      received.push(...page.map((r) => r.id))
      cursor = Number(page.at(-1)?.change_seq)
    }
    expect(received).toEqual(pushed)
  })

  it('does not serve a record again when its row is rewritten in place (purge, re-encryption)', async () => {
    const id = randomUUID()
    await push(change('Patient', id, at(1500, onlineDevice), { family: 'Kept' }))
    const cursor = await upToDate()
    await withTenant(pool, siteId, (client) =>
      client.query('UPDATE entities SET payload = payload WHERE site_id = $1 AND id = $2', [siteId, id]),
    )
    expect(await patientsAfter(cursor)).toEqual([])
  })

  /** Both read the record before either commits, unless one waits for the other. */
  it('keeps both edits when two workstations push the same record at the same time', async () => {
    const id = randomUUID()
    const fields = (hlc: string, ...names: string[]) =>
      Object.fromEntries(names.map((name) => [name, { hlc, deviceId: hlc.slice(22) }]))
    const t0 = at(400, onlineDevice)
    await push(
      change('Patient', id, t0, {
        phone: 'old',
        occupation: 'old',
        fieldMeta: fields(t0, 'phone', 'occupation'),
      }),
    )
    const t1 = at(410, 'desk0001')
    const t2 = at(420, 'desk0002')
    const phone = change('Patient', id, t1, { phone: 'new', fieldMeta: fields(t1, 'phone') }, 'update')
    const occupation = change(
      'Patient',
      id,
      t2,
      { occupation: 'new', fieldMeta: fields(t2, 'occupation') },
      'update',
    )

    let second: Promise<string[]> | undefined
    await withTenant(pool, siteId, async (client) => {
      await applyPushBatch(
        client,
        siteId,
        onlineDevice,
        { siteId, deviceId: onlineDevice, changes: [phone] },
        'Physician',
        null,
      )
      second = push(occupation)
      await someoneWaitsForALock()
    })
    expect(await second).toEqual(['applied'])

    const stored = await withTenant(pool, siteId, (client) =>
      loadEntitiesBatch(
        client,
        siteId,
        [{ entityType: 'Patient', entityId: id }],
        requirePayloadKeyring(),
      ),
    )
    expect(stored.get(`Patient:${id}`)?.payload).toMatchObject({ phone: 'new', occupation: 'new' })
  })

  /** One workstation fills a field the record never had; another edited a different field and sent first. */
  it('keeps the first value of a field sent late, when another field was edited first', async () => {
    const id = randomUUID()
    const fields = (hlc: string, ...names: string[]) =>
      Object.fromEntries(names.map((name) => [name, { hlc, deviceId: hlc.slice(22) }]))
    const t0 = at(500, onlineDevice)
    await push(change('Patient', id, t0, { family: 'Created', fieldMeta: fields(t0, 'family') }))
    const t1 = at(510, 'offline1')
    const t2 = at(520, 'desk0002')
    const occupation = change(
      'Patient',
      id,
      t2,
      { occupation: 'first sent', fieldMeta: fields(t2, 'occupation') },
      'update',
    )
    const phone = change(
      'Patient',
      id,
      t1,
      { phone: 'sent late', fieldMeta: fields(t1, 'phone') },
      'update',
    )

    expect(await push(occupation)).toEqual(['applied'])
    expect(await push(phone)).toEqual(['applied'])

    const stored = await withTenant(pool, siteId, (client) =>
      loadEntitiesBatch(
        client,
        siteId,
        [{ entityType: 'Patient', entityId: id }],
        requirePayloadKeyring(),
      ),
    )
    expect(stored.get(`Patient:${id}`)?.payload).toMatchObject({
      family: 'Created',
      occupation: 'first sent',
      phone: 'sent late',
    })
  })

  /** Waits until another session of this database is blocked on a lock: the race is then certain. */
  async function someoneWaitsForALock(): Promise<void> {
    await vi.waitFor(
      async () => {
        const { rows } = await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        )
        expect(rows[0]?.n).toBeGreaterThan(0)
      },
      { timeout: 5_000, interval: 20 },
    )
  }
})
