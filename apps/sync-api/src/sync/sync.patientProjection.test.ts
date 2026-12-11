import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import type { PushChangesRequest, WireChange } from '@kenelafia/api-contract'
import { decryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders, TEST_MAIN_USER } from './testHelpers.js'

/**
 * A partial-access Patient pull must not ship `enc`. The workstation DEK envelope seals
 * the whole domain record; hydrating it would restore every field `projectPatientForAccess` removed.
 */
describe('Patient pull projection (enc must not bypass role access)', () => {
  let pool: pg.Pool
  const siteId = `test-site-proj-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let physicianToken = ''
  let physicianPerson = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    physicianToken = boot.token
    physicianPerson = boot.personSession
    // Author gate needs a replicated User row, not only facility_users.
    await pushAs(physicianToken, physicianPerson, deviceId, [
      userBootstrap(TEST_MAIN_USER, 'Physician', deviceId, '000000000000890:00001:dev-main'),
    ])
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function pushAs(
    tok: string,
    personTok: string,
    dev: string,
    changes: WireChange[],
  ): Promise<void> {
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: syncAuthHeaders(tok, personTok, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ siteId, deviceId: dev, changes } satisfies PushChangesRequest),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: { outcome: string; reason?: string }[] }
    for (const r of body.results) {
      expect(r.outcome === 'applied' || r.outcome === 'duplicate', r.reason).toBe(true)
    }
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
      wallClock: '2026-10-10T11:00:00Z',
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
      },
    }
  }

  it('withholds enc + clinical from MedicalSecretary and enc + identity from TechnicalSupport', async () => {
    const patientId = randomUUID()
    const hlc = `000000000000900:00001:${deviceId.slice(0, 8)}`
    const fullEnc = {
      v: 1 as const,
      iv: 'aaaaaaaaaaaaaaaaaaaaaa',
      ct: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      alg: 'AES-GCM' as const,
    }
    await pushAs(physicianToken, physicianPerson, deviceId, [
      {
        changeId: randomUUID(),
        entityType: 'Patient',
        entityId: patientId,
        category: 'demographic',
        op: 'create',
        version: 1,
        baseVersion: null,
        hlc,
        deviceId,
        siteId,
        authorId: TEST_MAIN_USER,
        wallClock: '2026-10-10T12:00:00Z',
        changedFields: ['family', 'given', 'bloodGroup', 'allergiesSummary'],
        patch: {
          id: patientId,
          kind: 'Patient',
          siteId,
          version: 1,
          updatedAtHlc: hlc,
          deletedAt: null,
          del: 0,
          schemaVersion: 2,
          family: 'Konaté',
          given: ['Awa'],
          bloodGroup: 'O',
          allergiesSummary: 'pénicilline',
          enc: fullEnc,
        },
      },
    ])

    const deskDevice = randomUUID()
    const deskUser = randomUUID()
    const { token: deskTok, personSession: deskPerson } = await bindDeviceToRole(
      pool,
      siteId,
      deskDevice,
      deskUser,
      'MedicalSecretary',
    )
    const deskPull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(deskTok, deskPerson),
    })
    expect(deskPull.status).toBe(200)
    const deskBody = (await deskPull.json()) as {
      entities: Record<string, unknown>[]
    }
    const desk = deskBody.entities.find((e) => e.id === patientId)
    expect(desk).toBeDefined()
    expect(desk!.family).toBe('Konaté')
    expect(desk!.enc).toBeUndefined()
    expect(desk!.allergiesSummary).toBeUndefined()
    expect(desk!.bloodGroup).toBeUndefined()

    const supportDevice = randomUUID()
    const supportUser = randomUUID()
    const { token: supportTok, personSession: supportPerson } = await bindDeviceToRole(
      pool,
      siteId,
      supportDevice,
      supportUser,
      'TechnicalSupport',
    )
    const supportPull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(supportTok, supportPerson),
    })
    expect(supportPull.status).toBe(200)
    const supportBody = (await supportPull.json()) as {
      entities: Record<string, unknown>[]
    }
    const support = supportBody.entities.find((e) => e.id === patientId)
    expect(support).toBeDefined()
    expect(support!.family).toBeUndefined()
    expect(support!.enc).toBeUndefined()
    expect(support!.bloodGroup).toBe('O')
    expect(support!.allergiesSummary).toBe('pénicilline')

    // Physician still receives the seal — hydrate authority for full access.
    const physPull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(physicianToken, physicianPerson),
    })
    const physBody = (await physPull.json()) as { entities: Record<string, unknown>[] }
    const phys = physBody.entities.find((e) => e.id === patientId)
    expect(phys?.enc).toEqual(fullEnc)
  })

  it('refuses to let a secretary update replace the workstation enc with a hollow seal', async () => {
    const patientId = randomUUID()
    const createHlc = `000000000000910:00001:${deviceId.slice(0, 8)}`
    const goodEnc = {
      v: 1 as const,
      iv: 'cccccccccccccccccccccc',
      ct: 'dddddddddddddddddddddddddddddddd',
      alg: 'AES-GCM' as const,
    }
    await pushAs(physicianToken, physicianPerson, deviceId, [
      {
        changeId: randomUUID(),
        entityType: 'Patient',
        entityId: patientId,
        category: 'demographic',
        op: 'create',
        version: 1,
        baseVersion: null,
        hlc: createHlc,
        deviceId,
        siteId,
        authorId: TEST_MAIN_USER,
        wallClock: '2026-10-10T12:01:00Z',
        changedFields: ['family', 'bloodGroup', 'allergiesSummary'],
        patch: {
          id: patientId,
          kind: 'Patient',
          siteId,
          version: 1,
          updatedAtHlc: createHlc,
          deletedAt: null,
          del: 0,
          schemaVersion: 2,
          family: 'Diallo',
          bloodGroup: 'A',
          allergiesSummary: 'arachide',
          enc: goodEnc,
        },
      },
    ])

    const deskDevice = randomUUID()
    const deskUser = randomUUID()
    const { token: deskTok, personSession: deskPerson } = await bindDeviceToRole(
      pool,
      siteId,
      deskDevice,
      deskUser,
      'MedicalSecretary',
    )
    await pushAs(deskTok, deskPerson, deskDevice, [
      userBootstrap(deskUser, 'MedicalSecretary', deskDevice, '000000000000911:00001:dev-desk'),
    ])

    const hollowEnc = {
      v: 1 as const,
      iv: 'eeeeeeeeeeeeeeeeeeeeee',
      ct: 'ffffffffffffffffffffffffffffffff',
      alg: 'AES-GCM' as const,
    }
    const updateHlc = `000000000000920:00001:${deskDevice.slice(0, 8)}`
    await pushAs(deskTok, deskPerson, deskDevice, [
      {
        changeId: randomUUID(),
        entityType: 'Patient',
        entityId: patientId,
        category: 'demographic',
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: updateHlc,
        deviceId: deskDevice,
        siteId,
        authorId: deskUser,
        wallClock: '2026-10-10T12:03:00Z',
        changedFields: ['phone', 'allergiesSummary'],
        patch: {
          id: patientId,
          kind: 'Patient',
          version: 2,
          updatedAtHlc: updateHlc,
          phone: '+221000000001',
          // Malicious / accidental: clinical field + hollow seal from a projected local row.
          allergiesSummary: 'SHOULD-NOT-LAND',
          enc: hollowEnc,
        },
      },
    ])

    const physPull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(physicianToken, physicianPerson),
    })
    const physBody = (await physPull.json()) as { entities: Record<string, unknown>[] }
    const phys = physBody.entities.find((e) => e.id === patientId)
    // Hollow seal must not win — full-access pull still carries the physician envelope.
    expect(phys?.enc).toEqual(goodEnc)

    // Clinical stub on the server is untouched; phone landed in the identity vault.
    const stored = await pool.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM entities WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2`,
      [siteId, patientId],
    )
    const clear = decryptPayload(
      singleKeyring('test-payload-secret-min32-characters!!'),
      siteId,
      stored.rows[0].payload,
    )
    expect(clear.allergiesSummary).toBe('arachide')
    expect(clear.enc).toEqual(goodEnc)

    const deskPull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(deskTok, deskPerson),
    })
    const deskBody = (await deskPull.json()) as { entities: Record<string, unknown>[] }
    const deskRow = deskBody.entities.find((e) => e.id === patientId)
    expect(deskRow?.phone).toBe('+221000000001')
    expect(deskRow?.enc).toBeUndefined()
    expect(deskRow?.allergiesSummary).toBeUndefined()

    // ADR 0007: the physician gets the front desk's correction, which no envelope holds. The front
    // desk still gets nothing clinical.
    const merged = async (headers: Record<string, string>) => {
      const res = await createApp(pool).request('/api/v1/sync/entities/Patient?sinceSeq=0&merged=1', {
        headers,
      })
      const body = (await res.json()) as { merged?: boolean; entities: Record<string, unknown>[] }
      expect(body.merged).toBe(true)
      return body.entities.find((e) => e.id === patientId)
    }
    expect(await merged(syncAuthHeaders(physicianToken, physicianPerson))).toMatchObject({
      family: 'Diallo',
      phone: '+221000000001',
      allergiesSummary: 'arachide',
    })
    const deskMerged = await merged(syncAuthHeaders(deskTok, deskPerson))
    expect(deskMerged).toMatchObject({ family: 'Diallo', phone: '+221000000001' })
    for (const withheld of ['enc', 'allergiesSummary', 'bloodGroup']) {
      expect(deskMerged).not.toHaveProperty(withheld)
    }
  })
})
