import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DirectoryResponse, PushChangesRequest, WireChange } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { storeAgenda, storeMotive } from '../test/bookingFixture.js'
import {
  accountUsername,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
  TEST_AUTHOR,
  TEST_MAIN_USER,
} from '../sync/testHelpers.js'

/**
 * The directory keeps each facility's specialties and first free time in the server process.
 * A facility that publishes its motives and agendas after the directory first read it
 * must appear with them on the next search, not ten minutes later.
 */
describe('the directory follows what a facility publishes', () => {
  let pool: pg.Pool
  let hlc = 0
  const nextHlc = () => `${String(2_000_000 + ++hlc).padStart(15, '0')}:00000:dev-directory`

  beforeAll(async () => {
    pool = await openTestPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  /** A verified facility listed in the directory, in a city of its own, with no agenda yet. */
  async function listedFacility() {
    const site = await seedSignedInSite(pool)
    const city = `Kayes-${randomUUID().slice(0, 6)}`
    await pool.query(`UPDATE sites SET verified_at = now(), config = $2::jsonb WHERE id = $1`, [
      site.siteId,
      JSON.stringify({
        timeZone: 'UTC',
        city,
        booking: {
          enabled: true,
          horizonDays: 14,
          minLeadMinutes: 0,
          cancelCutoffHours: 2,
          directoryListed: true,
          paymentMethods: ['cash'],
          languages: ['fr'],
        },
      }),
    ])

    async function push(changes: WireChange[]): Promise<void> {
      const body: PushChangesRequest = { siteId: site.siteId, deviceId: site.deviceId, changes }
      const res = await createApp(pool).request('/api/v1/sync/push', {
        method: 'POST',
        headers: syncAuthHeaders(site.token, site.personSession, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(body),
      })
      const out = (await res.json()) as { acked: string[] }
      expect(res.status, JSON.stringify(out)).toBe(200)
      expect(out.acked, JSON.stringify(out)).toEqual(changes.map((c) => c.changeId))
    }

    function change(
      entityType: 'User' | 'VisitMotive' | 'PractitionerAgenda',
      entityId: string,
      version: number,
      fields: Record<string, unknown>,
    ): WireChange {
      const stamp = nextHlc()
      return {
        changeId: randomUUID(),
        entityType,
        entityId,
        category: entityType === 'User' ? 'system' : 'config',
        op: version === 1 ? 'create' : 'update',
        version,
        baseVersion: version === 1 ? null : version - 1,
        hlc: stamp,
        deviceId: site.deviceId,
        siteId: site.siteId,
        authorId: TEST_AUTHOR,
        wallClock: '2026-10-14T08:00:00Z',
        changedFields: Object.keys(fields),
        patch: {
          id: entityId,
          kind: entityType,
          siteId: site.siteId,
          version,
          updatedAtHlc: stamp,
          createdAt: '2026-10-14T08:00:00.000Z',
          deletedAt: null,
          del: 0,
          ...fields,
        },
      }
    }

    // The author's own record first, as a workstation's first push carries it.
    await push([
      change('User', TEST_AUTHOR, 1, {
        name: 'Physician',
        role: 'Physician',
        username: accountUsername(TEST_AUTHOR),
      }),
    ])

    const agendaId = randomUUID()
    const agenda = (version: number, specialty: string) =>
      change('PractitionerAgenda', agendaId, version, {
        practitionerId: TEST_MAIN_USER,
        onlineBookable: true,
        acceptsNewPatients: true,
        specialty,
        languages: ['fr'],
        stepMinutes: 30,
        weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
      })
    const motive = change('VisitMotive', randomUUID(), 1, {
      label: 'Consultation',
      durationMinutes: 30,
      audience: 'public',
      practitionerIds: [],
      sortOrder: 0,
      active: true,
    })

    async function card() {
      const res = await createApp(pool).request(`/api/v1/directory?city=${encodeURIComponent(city)}`)
      expect(res.status).toBe(200)
      const answer = (await res.json()) as DirectoryResponse
      expect(answer.entries.map((e) => e.siteId)).toEqual([site.siteId])
      return answer.entries[0]
    }

    return { siteId: site.siteId, push, agenda, motive, card }
  }

  it('lists a facility’s specialties as soon as its desk publishes its first agenda', async () => {
    const facility = await listedFacility()
    // Read once while the facility is still setting up: nothing bookable yet.
    expect(await facility.card()).toMatchObject({ specialties: [], firstOpening: null })

    await facility.push([facility.motive, facility.agenda(1, 'pediatrics')])
    const card = await facility.card()
    expect(card?.specialties).toEqual(['pediatrics'])
    expect(card?.firstOpening).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/))
  })

  it('does not keep a facility with nothing bookable, whatever path its agenda takes', async () => {
    // A parked change an operator requeues is stored without a push: only the empty card's
    // absence from the cache lets the next search see it.
    const facility = await listedFacility()
    expect(await facility.card()).toMatchObject({ specialties: [] })
    await storeMotive(pool, facility.siteId, randomUUID())
    await storeAgenda(pool, facility.siteId, TEST_MAIN_USER, { specialty: 'dermatology' })
    expect((await facility.card())?.specialties).toEqual(['dermatology'])
  })

  it('shows a changed agenda on the next search', async () => {
    const facility = await listedFacility()
    await facility.push([facility.motive, facility.agenda(1, 'pediatrics')])
    expect((await facility.card())?.specialties).toEqual(['pediatrics'])

    await facility.push([facility.agenda(2, 'cardiology')])
    expect((await facility.card())?.specialties).toEqual(['cardiology'])
  })
})
