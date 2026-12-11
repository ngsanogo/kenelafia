import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import type { PushChangesRequest, WireChange } from '@kenelafia/api-contract'
import { bindDeviceToRole, syncAuthHeaders, bootSyncApiFixture } from './testHelpers.js'

/**
 * Server module gating on `/push`: a crafted push must not write an optional module's records
 * (imaging, pharmacy) into a practice that is not entitled to it. The browser hides the module, but
 * a boundary the server does not enforce is a comment, not a boundary.
 */
describe('server module gating on /push', () => {
  let pool: pg.Pool
  const siteId = `test-site-mod-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
    // The fixture site entitles no optional module — imaging is off. Leave it.
  })

  afterAll(async () => {
    await pool?.end()
  })

  /** Entitle (or withdraw) the optional imaging module, as the platform console does. */
  async function entitleImaging(on: boolean): Promise<void> {
    await pool.query(
      `UPDATE sites SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{moduleFlags}', $2::jsonb)
       WHERE id = $1`,
      [siteId, JSON.stringify({ imaging: on })],
    )
  }

  async function pushAs(
    tok: string,
    personTok: string,
    dev: string,
    changes: WireChange[],
  ): Promise<{ results: { changeId: string; outcome: string; reason?: string }[] }> {
    const app = createApp(pool)
    const res = await app.request('/api/v1/sync/push', {
      method: 'POST',
      headers: syncAuthHeaders(tok, personTok, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ siteId, deviceId: dev, changes } satisfies PushChangesRequest),
    })
    expect(res.status).toBe(200)
    return (await res.json()) as { results: { changeId: string; outcome: string; reason?: string }[] }
  }

  function userBootstrap(user: string, role: string, dev: string, hlc: string): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'User',
      entityId: user,
      category: 'system',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc,
      deviceId: dev,
      siteId,
      authorId: user,
      wallClock: '2026-08-06T20:00:00Z',
      changedFields: ['name', 'role'],
      patch: {
        id: user,
        kind: 'User',
        siteId,
        version: 1,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        name: role,
        role,
        username: `wire-${user.slice(-6)}`,
      },
    }
  }

  function change(
    entityType: WireChange['entityType'],
    entityId: string,
    author: string,
    dev: string,
    op: WireChange['op'],
    version: number,
    hlc: string,
    fields: Record<string, unknown>,
  ): WireChange {
    return {
      changeId: randomUUID(),
      entityType,
      entityId,
      category: 'clinical',
      op,
      version,
      baseVersion: op === 'update' ? version - 1 : null,
      hlc,
      deviceId: dev,
      siteId,
      authorId: author,
      wallClock: '2026-08-06T20:05:00Z',
      changedFields: Object.keys(fields),
      patch: {
        id: entityId,
        kind: entityType,
        siteId,
        version,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        ...fields,
      },
    }
  }

  it('without the imaging entitlement: a Physician cannot push an ImagingOrder (module_disabled)', async () => {
    assertReady(token, 'token')
    const drUser = '00000000-0000-4000-8000-0000000000d1'
    const drDevice = randomUUID()
    const orderId = '00000000-0000-4000-8000-0000000000d2'
    const { token: drToken, personSession: drPerson } = await bindDeviceToRole(
      pool,
      siteId,
      drDevice,
      drUser,
      'Physician',
    )

    await pushAs(drToken, drPerson, drDevice, [
      userBootstrap(drUser, 'Physician', drDevice, '000000000000100:00001:dev-dr'),
    ])

    const out = await pushAs(drToken, drPerson, drDevice, [
      change('ImagingOrder', orderId, drUser, drDevice, 'create', 1, '000000000000110:00001:dev-dr', {
        patientId: '00000000-0000-4000-8000-0000000000d3',
        status: 'requested',
      }),
    ])
    expect(out.results[0]?.outcome).toBe('review')
    expect(out.results[0]?.reason).toBe('module_disabled')

    const app = createApp(pool)
    const pull = await app.request('/api/v1/sync/entities/ImagingOrder', {
      headers: syncAuthHeaders(drToken, drPerson),
    })
    const body = (await pull.json()) as { entities: { id: string }[] }
    expect(body.entities.find((e) => e.id === orderId)).toBeUndefined()
  })

  it('with the imaging entitlement: the same ImagingOrder applies', async () => {
    assertReady(token, 'token')
    await entitleImaging(true)
    try {
      const drUser = '00000000-0000-4000-8000-0000000000d4'
      const drDevice = randomUUID()
      const orderId = '00000000-0000-4000-8000-0000000000d5'
      const { token: drToken, personSession: drPerson } = await bindDeviceToRole(
        pool,
        siteId,
        drDevice,
        drUser,
        'Physician',
      )

      await pushAs(drToken, drPerson, drDevice, [
        userBootstrap(drUser, 'Physician', drDevice, '000000000000200:00001:dev-dr'),
      ])

      const out = await pushAs(drToken, drPerson, drDevice, [
        change('ImagingOrder', orderId, drUser, drDevice, 'create', 1, '000000000000210:00001:dev-dr', {
          patientId: '00000000-0000-4000-8000-0000000000d6',
          status: 'requested',
        }),
      ])
      expect(out.results[0]?.outcome).toBe('applied')
    } finally {
      await entitleImaging(false)
    }
  })

  it('authz before module_disabled: an imaging:write forge of a signed report is terminal, not retryable', async () => {
    // `module_disabled` must park AFTER the privileged-field gate: parking it first would let a nurse
    // push `status: 'reported'` while imaging is off, then have requeue apply it under a physician
    // authorId once the module returns. Authz must refuse first (terminal).
    assertReady(token, 'token')
    const nurseUser = '00000000-0000-4000-8000-0000000000e1'
    const nurseDevice = randomUUID()
    const orderId = '00000000-0000-4000-8000-0000000000e2'
    const { token: nurseToken, personSession: nursePerson } = await bindDeviceToRole(
      pool,
      siteId,
      nurseDevice,
      nurseUser,
      'Nurse',
    )

    await pushAs(nurseToken, nursePerson, nurseDevice, [
      userBootstrap(nurseUser, 'Nurse', nurseDevice, '000000000000400:00001:dev-nurse'),
    ])

    // Seed an order the nurse may write, then attempt a privileged-field forge while the imaging
    // entitlement is withdrawn.
    await entitleImaging(true)
    const seeded = await pushAs(nurseToken, nursePerson, nurseDevice, [
      change(
        'ImagingOrder',
        orderId,
        nurseUser,
        nurseDevice,
        'create',
        1,
        '000000000000410:00001:dev-nurse',
        {
          patientId: '00000000-0000-4000-8000-0000000000e3',
          status: 'acquired',
        },
      ),
    ])
    expect(seeded.results[0]?.outcome).toBe('applied')
    await entitleImaging(false)

    const forged = await pushAs(nurseToken, nursePerson, nurseDevice, [
      change(
        'ImagingOrder',
        orderId,
        nurseUser,
        nurseDevice,
        'update',
        2,
        '000000000000420:00001:dev-nurse',
        {
          status: 'reported',
        },
      ),
    ])
    expect(forged.results[0]?.outcome).toBe('review')
    expect(forged.results[0]?.reason).toBe('forbidden_field')
    expect(forged.results[0]?.reason).not.toBe('module_disabled')
  })

  it('a report forged under a physician authorId while the module is off never lands, even after the module returns', async () => {
    // The full laundering path the ordering closes: the nurse names a PHYSICIAN as author (a
    // client-chosen field), the module is off, so a retryable `module_disabled` park would later be
    // requeued under the physician's current role — which holds imaging:report. The session-role
    // gate refuses it terminally first, so neither the module coming back nor a requeue can apply it.
    assertReady(token, 'token')
    const nurseUser = '00000000-0000-4000-8000-0000000000e4'
    const nurseDevice = randomUUID()
    const physicianUser = '00000000-0000-4000-8000-0000000000e5'
    const physicianDevice = randomUUID()
    const adminUser = '00000000-0000-4000-8000-0000000000e6'
    const adminDevice = randomUUID()
    const orderId = '00000000-0000-4000-8000-0000000000e7'
    const nurse = await bindDeviceToRole(pool, siteId, nurseDevice, nurseUser, 'Nurse')
    const physician = await bindDeviceToRole(pool, siteId, physicianDevice, physicianUser, 'Physician')
    const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
    await pushAs(nurse.token, nurse.personSession, nurseDevice, [
      userBootstrap(nurseUser, 'Nurse', nurseDevice, '000000000000500:00001:dev-nurse'),
    ])
    await pushAs(physician.token, physician.personSession, physicianDevice, [
      userBootstrap(physicianUser, 'Physician', physicianDevice, '000000000000501:00001:dev-phys'),
    ])

    await entitleImaging(true)
    const seeded = await pushAs(nurse.token, nurse.personSession, nurseDevice, [
      change(
        'ImagingOrder',
        orderId,
        nurseUser,
        nurseDevice,
        'create',
        1,
        '000000000000510:00001:dev-nurse',
        {
          patientId: '00000000-0000-4000-8000-0000000000e8',
          status: 'acquired',
        },
      ),
    ])
    expect(seeded.results[0]?.outcome).toBe('applied')
    await entitleImaging(false)

    const forgedChange = change(
      'ImagingOrder',
      orderId,
      physicianUser,
      nurseDevice,
      'update',
      2,
      '000000000000520:00001:dev-nurse',
      { status: 'reported', reportSignature: { signatoryId: physicianUser } },
    )
    const forged = await pushAs(nurse.token, nurse.personSession, nurseDevice, [forgedChange])
    expect(forged.results[0]?.reason).toBe('forbidden_field')

    // The module returns; an administrator tries to requeue the parked change.
    await entitleImaging(true)
    try {
      const requeue = await createApp(pool).request(
        `/api/v1/sync/review/${forgedChange.changeId}/requeue`,
        { method: 'POST', headers: syncAuthHeaders(admin.token, admin.personSession) },
      )
      expect(requeue.status).toBe(409)
      expect(((await requeue.json()) as { reason?: string }).reason).toBe('forbidden_field')

      const pull = await createApp(pool).request('/api/v1/sync/entities/ImagingOrder', {
        headers: syncAuthHeaders(admin.token, admin.personSession),
      })
      const body = (await pull.json()) as { entities: { id: string; status?: string }[] }
      expect(body.entities.find((e) => e.id === orderId)?.status).toBe('acquired')
    } finally {
      await entitleImaging(false)
    }
  })

  it('a change parked module_disabled meets the HLC gate on requeue — it never reached it on push', async () => {
    assertReady(token, 'token')
    const drUser = '00000000-0000-4000-8000-0000000000f1'
    const drDevice = randomUUID()
    const adminUser = '00000000-0000-4000-8000-0000000000f2'
    const adminDevice = randomUUID()
    const orderId = '00000000-0000-4000-8000-0000000000f3'
    const dr = await bindDeviceToRole(pool, siteId, drDevice, drUser, 'Physician')
    const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
    await pushAs(dr.token, dr.personSession, drDevice, [
      userBootstrap(drUser, 'Physician', drDevice, '000000000000600:00001:dev-dr'),
    ])
    // Well-formed but ~year 33000: a workstation whose clock restarted in the far future.
    const poisoned = change(
      'ImagingOrder',
      orderId,
      drUser,
      drDevice,
      'create',
      1,
      '999999999999999:99999:dev-dr',
      {
        patientId: '00000000-0000-4000-8000-0000000000f4',
        status: 'requested',
      },
    )
    const parked = await pushAs(dr.token, dr.personSession, drDevice, [poisoned])
    expect(parked.results[0]?.reason).toBe('module_disabled')

    await entitleImaging(true)
    try {
      const res = await createApp(pool).request(`/api/v1/sync/review/${poisoned.changeId}/requeue`, {
        method: 'POST',
        headers: syncAuthHeaders(admin.token, admin.personSession),
      })
      expect(await res.json()).toMatchObject({ outcome: 'review', reason: 'implausible_hlc' })
      const pull = await createApp(pool).request('/api/v1/sync/entities/ImagingOrder', {
        headers: syncAuthHeaders(admin.token, admin.personSession),
      })
      const body = (await pull.json()) as { entities: { id: string }[] }
      expect(body.entities.find((e) => e.id === orderId)).toBeUndefined()
    } finally {
      await entitleImaging(false)
    }
  })

  /** The modules the platform console ticked for this facility, and nothing else. */
  async function entitleOnly(modules: readonly string[] | null): Promise<void> {
    const config =
      modules === null
        ? {}
        : {
            moduleEntitlements: 'explicit',
            moduleFlags: Object.fromEntries(modules.map((id) => [id, true])),
          }
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify(config),
    ])
  }

  it('a facility that bought the agenda and the patient account keeps its patient file and refuses a consultation', async () => {
    await entitleOnly(['agenda', 'portal'])
    try {
      const drUser = '00000000-0000-4000-8000-0000000000e1'
      const drDevice = randomUUID()
      const patientId = randomUUID()
      const { token: drToken, personSession: drPerson } = await bindDeviceToRole(
        pool,
        siteId,
        drDevice,
        drUser,
        'Physician',
      )
      const out = await pushAs(drToken, drPerson, drDevice, [
        userBootstrap(drUser, 'Physician', drDevice, '000000000000400:00001:dev-dr'),
        change('Patient', patientId, drUser, drDevice, 'create', 1, '000000000000410:00001:dev-dr', {
          family: 'Test',
          given: 'Agenda',
        }),
        change(
          'Encounter',
          randomUUID(),
          drUser,
          drDevice,
          'create',
          1,
          '000000000000420:00001:dev-dr',
          {
            patientId,
            status: 'in-progress',
          },
        ),
      ])
      expect(out.results[1]).toMatchObject({ outcome: 'applied' })
      expect(out.results[2]).toMatchObject({ outcome: 'review', reason: 'module_disabled' })
    } finally {
      await entitleOnly(null)
    }
  })

  it('a facility that bought the chart alone refuses an appointment', async () => {
    await entitleOnly(['record'])
    try {
      const drUser = '00000000-0000-4000-8000-0000000000e2'
      const drDevice = randomUUID()
      const { token: drToken, personSession: drPerson } = await bindDeviceToRole(
        pool,
        siteId,
        drDevice,
        drUser,
        'Physician',
      )
      const out = await pushAs(drToken, drPerson, drDevice, [
        userBootstrap(drUser, 'Physician', drDevice, '000000000000500:00001:dev-dr'),
        change(
          'Appointment',
          randomUUID(),
          drUser,
          drDevice,
          'create',
          1,
          '000000000000510:00001:dev-dr',
          {
            patientId: randomUUID(),
            status: 'booked',
          },
        ),
      ])
      expect(out.results[1]).toMatchObject({ outcome: 'review', reason: 'module_disabled' })
    } finally {
      await entitleOnly(null)
    }
  })

  it('core Patient writes still apply on practice (module gate must not over-refuse)', async () => {
    assertReady(token, 'token')
    assertReady(personSession, 'personSession')
    const patientId = randomUUID()
    const author = '00000000-0000-4000-8000-0000000000a0'
    const out = await pushAs(token, personSession, deviceId, [
      userBootstrap(author, 'Physician', deviceId, '000000000000300:00001:dev-main'),
      change('Patient', patientId, author, deviceId, 'create', 1, '000000000000310:00001:dev-main', {
        family: 'Test',
        given: 'Module',
      }),
    ])
    const patientResult =
      out.results.find((r) => r.changeId !== out.results[0]?.changeId) ?? out.results[1]
    // User bootstrap + Patient — accept either applied (or duplicate on re-bootstrap).
    expect(out.results.some((r) => r.outcome === 'applied' || r.outcome === 'duplicate')).toBe(true)
    expect(patientResult?.reason).not.toBe('module_disabled')
  })
})
