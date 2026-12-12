import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import { disambiguateUsername, type PushChangesRequest, type WireChange } from '@kenelafia/api-contract'
import { bindDeviceToRole, syncAuthHeaders, bootSyncApiFixture } from './testHelpers.js'

describe('sync API (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  // Unique per run — see sync/testHelpers.ts and the former sync.test.ts deviceId note.
  const deviceId = randomUUID()
  let token = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    // Imaging is an optional module, off on a new practice. The privileged-field tests need it
    // entitled, or the module gate would park every ImagingOrder before the field gate.
    await pool.query(
      `UPDATE sites SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{moduleFlags}', $2::jsonb)
       WHERE id = $1`,
      [siteId, JSON.stringify({ imaging: true })],
    )
  })

  afterAll(async () => {
    await pool?.end()
  })

  /**
   * FIELD-LEVEL server RBAC. `canWriteEntity` gates the entity TYPE; it cannot stop
   * an `imaging:write` holder from forging the senior `imaging:report` signature — both are
   * `ImagingOrder` writes. The client asserts this separation (repo/imaging.ts), but "/push is
   * directly callable", so the server must re-check the privileged field on BOTH the push and replay
   * paths.
   */
  describe('server-side write authorization on the directly-callable /push', () => {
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
        wallClock: '2026-07-22T09:00:00Z',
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
      category: WireChange['category'] = 'clinical',
    ): WireChange {
      return {
        changeId: randomUUID(),
        entityType,
        entityId,
        category,
        op,
        version,
        baseVersion: op === 'update' ? version - 1 : null,
        hlc,
        deviceId: dev,
        siteId,
        authorId: author,
        wallClock: '2026-07-22T09:05:00Z',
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
    async function pullStatus(
      tok: string,
      person: string,
      orderId: string,
    ): Promise<string | undefined> {
      const app = createApp(pool)
      const res = await app.request('/api/v1/sync/entities/ImagingOrder', {
        headers: syncAuthHeaders(tok, person),
      })
      const body = (await res.json()) as { entities: { id: string; status?: string }[] }
      return body.entities.find((e) => e.id === orderId)?.status
    }

    it('push path: an imaging:write nurse cannot forge a signed report; an imaging:report physician can', async () => {
      assertReady(token, 'token')
      const nurseUser = '00000000-0000-4000-8000-0000000000be'
      const nurseDevice = randomUUID()
      const drUser = '00000000-0000-4000-8000-0000000000bc'
      const drDevice = randomUUID()
      const orderId = '00000000-0000-4000-8000-0000000000c6'
      const { token: nurseToken, personSession: nurseTokenPerson } = await bindDeviceToRole(
        pool,
        siteId,
        nurseDevice,
        nurseUser,
        'Nurse',
      )
      const { token: drToken, personSession: drTokenPerson } = await bindDeviceToRole(
        pool,
        siteId,
        drDevice,
        drUser,
        'Physician',
      )

      // Author User entities (the author gate needs them) + an acquired, unsigned order.
      await pushAs(nurseToken, nurseTokenPerson, nurseDevice, [
        userBootstrap(nurseUser, 'Nurse', nurseDevice, '000000000000250:00001:dev-nur'),
      ])
      const created = await pushAs(nurseToken, nurseTokenPerson, nurseDevice, [
        change(
          'ImagingOrder',
          orderId,
          nurseUser,
          nurseDevice,
          'create',
          1,
          '000000000000260:00001:dev-nur',
          {
            patientId: '00000000-0000-4000-8000-0000000000ff',
            status: 'acquired',
            orderedAt: '2026-07-22T08:00:00',
          },
        ),
      ])
      expect(created.results[0]?.outcome).toBe('applied')

      // FORGE: the nurse's own session signs the report. Parked, terminal.
      const forge = await pushAs(nurseToken, nurseTokenPerson, nurseDevice, [
        change(
          'ImagingOrder',
          orderId,
          nurseUser,
          nurseDevice,
          'update',
          2,
          '000000000000270:00001:dev-nur',
          {
            status: 'reported',
            reportConclusion: 'No acute finding.',
            reportSignature: { signatoryId: nurseUser, signatoryRole: 'Nurse' },
          },
        ),
      ])
      expect(forge.results[0]?.outcome).toBe('review')
      expect(forge.results[0]?.reason).toBe('forbidden_field')
      // The signature did NOT land: the order is still unsigned on the server.
      expect(await pullStatus(nurseToken, nurseTokenPerson, orderId)).toBe('acquired')

      // A Physician session (holds imaging:report) performs the very same act → applied.
      await pushAs(drToken, drTokenPerson, drDevice, [
        userBootstrap(drUser, 'Physician', drDevice, '000000000000230:00001:dev-dr'),
      ])
      const signed = await pushAs(drToken, drTokenPerson, drDevice, [
        change('ImagingOrder', orderId, drUser, drDevice, 'update', 2, '000000000000280:00001:dev-dr', {
          status: 'reported',
          reportConclusion: 'No acute finding.',
          reportSignature: { signatoryId: drUser, signatoryRole: 'Physician' },
        }),
      ])
      expect(signed.results[0]?.outcome).toBe('applied')
      expect(await pullStatus(drToken, drTokenPerson, orderId)).toBe('reported')
    })

    it('replay path: a parked privileged change is re-checked against the author CURRENT role', async () => {
      assertReady(token, 'token')
      const physUser = '00000000-0000-4000-8000-0000000000c7'
      const physDevice = randomUUID()
      const adminUser = '00000000-0000-4000-8000-0000000000c9'
      const adminDevice = randomUUID()
      const orderId = '00000000-0000-4000-8000-0000000000cb'
      const { token: physToken, personSession: physTokenPerson } = await bindDeviceToRole(
        pool,
        siteId,
        physDevice,
        physUser,
        'Physician',
      )

      await pushAs(physToken, physTokenPerson, physDevice, [
        userBootstrap(physUser, 'Physician', physDevice, '000000000000300:00001:dev-p'),
      ])
      // A report signature for an order the server has never seen → parks update_without_base (one of
      // the only retryable reasons, hence the only way to reach the replay path). The Physician session
      // clears the field gate on push — so this reaches the queue instead of forbidden_field.
      const parkChange = change(
        'ImagingOrder',
        orderId,
        physUser,
        physDevice,
        'update',
        2,
        '000000000000310:00001:dev-p',
        {
          status: 'reported',
          reportSignature: { signatoryId: physUser },
        },
      )
      const parked = await pushAs(physToken, physTokenPerson, physDevice, [parkChange])
      expect(parked.results[0]?.reason).toBe('update_without_base')

      // The author is DEMOTED to a role without imaging:report before the change is replayed.
      await pool.query(`UPDATE facility_users SET role = 'Nurse' WHERE site_id = $1 AND user_id = $2`, [
        siteId,
        physUser,
      ])

      // An ItAdmin requeues it. Replay re-derives the author's CURRENT role → now lacks imaging:report,
      // so the field gate reparks it forbidden_field instead of waving the release through.
      const { token: adminToken, personSession: adminTokenPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )
      const requeue = await createApp(pool).request(
        `/api/v1/sync/review/${parkChange.changeId}/requeue`,
        {
          method: 'POST',
          headers: syncAuthHeaders(adminToken, adminTokenPerson),
        },
      )
      expect(requeue.status).toBe(200)
      const out = (await requeue.json()) as { outcome: string; reason?: string }
      expect(out.outcome).toBe('review')
      expect(out.reason).toBe('forbidden_field')
    })

    /**
     * `User` has no entity-level write gate (a person edits their own name), so before the
     * `User.role` field rule any session could push its own `User` with a stronger role, and every
     * workstation that pulled it computed permissions from it. Changing a role is `user:manage`; a
     * workstation recording the account it signed in with repeats the server's role and passes.
     */
    it('push path: only user:manage may change an account role; repeating the held role passes', async () => {
      assertReady(token, 'token')
      const nurseUser = '00000000-0000-4000-8000-0000000000f1'
      const nurseDevice = randomUUID()
      const strangerId = '00000000-0000-4000-8000-0000000000f2'
      const adminUser = '00000000-0000-4000-8000-0000000000f3'
      const adminDevice = randomUUID()
      const { token: nurseToken, personSession: nursePerson } = await bindDeviceToRole(
        pool,
        siteId,
        nurseDevice,
        nurseUser,
        'Nurse',
      )

      // The nurse's workstation records the account it signed in with — same role as the server's.
      const recorded = await pushAs(nurseToken, nursePerson, nurseDevice, [
        userBootstrap(nurseUser, 'Nurse', nurseDevice, '000000000000700:00001:dev-n'),
      ])
      expect(recorded.results[0]?.outcome).toBe('applied')

      // The same nurse promotes herself.
      const promote = await pushAs(nurseToken, nursePerson, nurseDevice, [
        change(
          'User',
          nurseUser,
          nurseUser,
          nurseDevice,
          'update',
          2,
          '000000000000710:00001:dev-n',
          {
            role: 'ItAdmin',
          },
          'system',
        ),
      ])
      expect(promote.results[0]?.outcome).toBe('review')
      expect(promote.results[0]?.reason).toBe('forbidden_field')

      // Or mints a fresh self-vouching account with an administrator role.
      const minted = await pushAs(nurseToken, nursePerson, nurseDevice, [
        userBootstrap(strangerId, 'ItAdmin', nurseDevice, '000000000000720:00001:dev-n'),
      ])
      expect(minted.results[0]?.outcome).toBe('review')
      expect(minted.results[0]?.reason).toBe('forbidden_field')

      const stored = await pool.query<{ id: string }>(
        `SELECT id FROM entities WHERE site_id = $1 AND entity_type = 'User' AND id = ANY($2::uuid[])`,
        [siteId, [nurseUser, strangerId]],
      )
      // The nurse's own record exists (the honest create); the minted administrator does not.
      expect(stored.rows.map((r) => r.id)).toEqual([nurseUser])
      const { rows: account } = await pool.query<{ role: string }>(
        'SELECT role FROM facility_users WHERE site_id = $1 AND user_id = $2',
        [siteId, nurseUser],
      )
      expect(account[0]?.role).toBe('Nurse')

      // An administrator (user:manage) changes the nurse's job: applied.
      const { token: adminToken, personSession: adminPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )
      await pushAs(adminToken, adminPerson, adminDevice, [
        userBootstrap(adminUser, 'ItAdmin', adminDevice, '000000000000730:00001:dev-adm'),
      ])
      const granted = await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'User',
          nurseUser,
          adminUser,
          adminDevice,
          'update',
          2,
          '000000000000740:00001:dev-adm',
          {
            role: 'Midwife',
          },
          'system',
        ),
      ])
      expect(granted.results[0]?.outcome).toBe('applied')
    })

    it('push path: only user:manage deactivates or reactivates an account; a colleague cannot', async () => {
      assertReady(token, 'token')
      const adminUser = '00000000-0000-4000-8000-0000000000e1'
      const adminDevice = randomUUID()
      const deskUser = '00000000-0000-4000-8000-0000000000e2'
      const deskDevice = randomUUID()
      const leaverUser = '00000000-0000-4000-8000-0000000000e3'
      const { token: adminToken, personSession: adminPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )
      const { token: deskToken, personSession: deskPerson } = await bindDeviceToRole(
        pool,
        siteId,
        deskDevice,
        deskUser,
        'MedicalSecretary',
      )
      await bindDeviceToRole(pool, siteId, randomUUID(), leaverUser, 'Physician')
      const deactivatedAt = async (user: string): Promise<Date | null | undefined> => {
        const { rows } = await pool.query<{ deactivated_at: Date | null }>(
          'SELECT deactivated_at FROM facility_users WHERE site_id = $1 AND user_id = $2',
          [siteId, user],
        )
        return rows[0]?.deactivated_at
      }
      const tombstone = { deletedAt: '2026-07-22T09:10:00.000Z', deleteReason: 'left', del: 1 }
      const cleared = { deletedAt: null, deletedBy: null, deleteReason: null, del: 0 }

      const seeded = await pushAs(adminToken, adminPerson, adminDevice, [
        userBootstrap(adminUser, 'ItAdmin', adminDevice, '000000000000750:00001:dev-adm'),
        userBootstrap(leaverUser, 'Physician', adminDevice, '000000000000751:00001:dev-adm'),
      ])
      expect(seeded.results.map((r) => r.outcome)).toEqual(['applied', 'applied'])
      // The desk's workstation records the account it signed in with, an active one: an honest write.
      const recorded = await pushAs(deskToken, deskPerson, deskDevice, [
        userBootstrap(deskUser, 'MedicalSecretary', deskDevice, '000000000000752:00001:dev-desk'),
      ])
      expect(recorded.results[0]?.outcome).toBe('applied')

      // The administrator deactivates the physician who left.
      const left = await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'User',
          leaverUser,
          adminUser,
          adminDevice,
          'delete',
          2,
          '000000000000760:00001:dev-adm',
          {
            ...tombstone,
            deletedBy: adminUser,
          },
          'system',
        ),
      ])
      expect(left.results[0]?.outcome).toBe('applied')
      expect(await deactivatedAt(leaverUser)).toBeInstanceOf(Date)

      // A colleague at the desk brings the account back: refused, and the account stays closed.
      const revived = await pushAs(deskToken, deskPerson, deskDevice, [
        change(
          'User',
          leaverUser,
          deskUser,
          deskDevice,
          'update',
          3,
          '000000000000770:00001:dev-desk',
          cleared,
          'system',
        ),
      ])
      expect(revived.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })
      expect(await deactivatedAt(leaverUser)).toBeInstanceOf(Date)

      // Nor may the desk close the administrator's account.
      const ousted = await pushAs(deskToken, deskPerson, deskDevice, [
        change(
          'User',
          adminUser,
          deskUser,
          deskDevice,
          'delete',
          2,
          '000000000000771:00001:dev-desk',
          {
            ...tombstone,
            deletedBy: deskUser,
          },
          'system',
        ),
      ])
      expect(ousted.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })
      expect(await deactivatedAt(adminUser)).toBeNull()

      // The administrator reactivates the physician: applied.
      const back = await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'User',
          leaverUser,
          adminUser,
          adminDevice,
          'update',
          3,
          '000000000000780:00001:dev-adm',
          cleared,
          'system',
        ),
      ])
      expect(back.results[0]?.outcome).toBe('applied')
      expect(await deactivatedAt(leaverUser)).toBeNull()
    })

    it("push path: a person renames their own account; a colleague renames nobody's", async () => {
      assertReady(token, 'token')
      const adminUser = '00000000-0000-4000-8000-0000000000d1'
      const adminDevice = randomUUID()
      const deskUser = '00000000-0000-4000-8000-0000000000d2'
      const deskDevice = randomUUID()
      const doctorUser = '00000000-0000-4000-8000-0000000000d3'
      const doctorDevice = randomUUID()
      const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
      const desk = await bindDeviceToRole(pool, siteId, deskDevice, deskUser, 'MedicalSecretary')
      const doctor = await bindDeviceToRole(pool, siteId, doctorDevice, doctorUser, 'Physician')
      const storedName = async (user: string): Promise<string | undefined> => {
        const res = await createApp(pool).request('/api/v1/sync/entities/User', {
          headers: syncAuthHeaders(admin.token, admin.personSession),
        })
        const body = (await res.json()) as { entities: { id: string; name?: string }[] }
        return body.entities.find((e) => e.id === user)?.name
      }

      // Each workstation records the account it signed in with: honest, the held name repeated.
      for (const [who, user, dev, role, hlc] of [
        [admin, adminUser, adminDevice, 'ItAdmin', '000000000000790:00001:dev-adm'],
        [desk, deskUser, deskDevice, 'MedicalSecretary', '000000000000791:00001:dev-desk'],
        [doctor, doctorUser, doctorDevice, 'Physician', '000000000000792:00001:dev-doc'],
      ] as const) {
        const recorded = await pushAs(who.token, who.personSession, dev, [
          userBootstrap(user, role, dev, hlc),
        ])
        expect(recorded.results[0]?.outcome).toBe('applied')
      }

      // The desk renames the physician: refused, the record keeps its name.
      const forged = await pushAs(desk.token, desk.personSession, deskDevice, [
        change(
          'User',
          doctorUser,
          deskUser,
          deskDevice,
          'update',
          2,
          '000000000000793:00001:dev-desk',
          { name: 'Dr Faux' },
          'system',
        ),
      ])
      expect(forged.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })
      expect(await storedName(doctorUser)).toBe('Physician')

      // The physician renames their own account: applied.
      const own = await pushAs(doctor.token, doctor.personSession, doctorDevice, [
        change(
          'User',
          doctorUser,
          doctorUser,
          doctorDevice,
          'update',
          2,
          '000000000000794:00001:dev-doc',
          { name: 'Dr Amadou Diallo' },
          'system',
        ),
      ])
      expect(own.results[0]?.outcome).toBe('applied')
      expect(await storedName(doctorUser)).toBe('Dr Amadou Diallo')

      // An administrator renames the desk's account: applied.
      const byAdmin = await pushAs(admin.token, admin.personSession, adminDevice, [
        change(
          'User',
          deskUser,
          adminUser,
          adminDevice,
          'update',
          2,
          '000000000000795:00001:dev-adm',
          { name: 'Mariam Coulibaly' },
          'system',
        ),
      ])
      expect(byAdmin.results[0]?.outcome).toBe('applied')
    })

    it("push path: a colleague moves nobody's login, but writes the twin rename a sync calls for", async () => {
      assertReady(token, 'token')
      const adminUser = '00000000-0000-4000-8000-0000000000c1'
      const adminDevice = randomUUID()
      const deskUser = '00000000-0000-4000-8000-0000000000c2'
      const deskDevice = randomUUID()
      const doctorUser = '00000000-0000-4000-8000-0000000000c3'
      const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
      const desk = await bindDeviceToRole(pool, siteId, deskDevice, deskUser, 'MedicalSecretary')
      await bindDeviceToRole(pool, siteId, randomUUID(), doctorUser, 'Physician')
      const seeded = await pushAs(admin.token, admin.personSession, adminDevice, [
        { ...userBootstrap(doctorUser, 'Physician', adminDevice, '000000000000796:00001:dev-adm') },
      ])
      expect(seeded.results[0]?.outcome).toBe('applied')
      // The desk's workstation records the account it signed in with, as every workstation does.
      const own = await pushAs(desk.token, desk.personSession, deskDevice, [
        userBootstrap(deskUser, 'MedicalSecretary', deskDevice, '000000000000796:00002:dev-desk'),
      ])
      expect(own.results[0]?.outcome).toBe('applied')
      const login = `wire-${doctorUser.slice(-6)}`

      const moved = await pushAs(desk.token, desk.personSession, deskDevice, [
        change(
          'User',
          doctorUser,
          deskUser,
          deskDevice,
          'update',
          2,
          '000000000000797:00001:dev-desk',
          { username: 'autre-login' },
          'system',
        ),
      ])
      expect(moved.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })

      const twin = await pushAs(desk.token, desk.personSession, deskDevice, [
        change(
          'User',
          doctorUser,
          deskUser,
          deskDevice,
          'update',
          2,
          '000000000000798:00001:dev-desk',
          { username: disambiguateUsername(login, doctorUser) },
          'system',
        ),
      ])
      expect(twin.results[0]?.outcome).toBe('applied')
    })

    it('push path: nobody writes their own professional number', async () => {
      assertReady(token, 'token')
      const adminUser = '00000000-0000-4000-8000-0000000000b7'
      const doctorUser = '00000000-0000-4000-8000-0000000000b9'
      const adminDevice = randomUUID()
      const doctorDevice = randomUUID()
      const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
      const doctor = await bindDeviceToRole(pool, siteId, doctorDevice, doctorUser, 'Physician')
      const write = async (
        by: 'admin' | 'doctor',
        version: number,
        hlc: string,
        professionalNumber: string | null,
      ) => {
        const [who, userId, device] =
          by === 'admin' ? [admin, adminUser, adminDevice] : [doctor, doctorUser, doctorDevice]
        const pushed = await pushAs(who.token, who.personSession, device, [
          change(
            'User',
            doctorUser,
            userId,
            device,
            'update',
            version,
            `${hlc}:00001:dev-${by}`,
            { professionalNumber },
            'system',
          ),
        ])
        return pushed.results[0]
      }
      for (const [who, user, device, role, hlc] of [
        [admin, adminUser, adminDevice, 'ItAdmin', '000000000000839:00001:dev-admin'],
        [doctor, doctorUser, doctorDevice, 'Physician', '000000000000840:00001:dev-doctor'],
      ] as const) {
        const recorded = await pushAs(who.token, who.personSession, device, [
          userBootstrap(user, role, device, hlc),
        ])
        expect(recorded.results[0]?.outcome).toBe('applied')
      }

      const refused = { outcome: 'review', reason: 'forbidden_field' }
      expect(await write('doctor', 2, '000000000000841', 'M-0000')).toMatchObject(refused)
      expect((await write('admin', 2, '000000000000842', 'M-1234'))?.outcome).toBe('applied')
      // Once recorded, they neither change nor clear it; repeating it is no change.
      expect(await write('doctor', 3, '000000000000843', null)).toMatchObject(refused)
      expect((await write('doctor', 3, '000000000000844', 'M-1234'))?.outcome).toBe('applied')
    })

    it('push path: only user:manage may set, move or clear an account last day', async () => {
      assertReady(token, 'token')
      // Distinct from the deactivation suite's e1–e3: same site, shared entity store.
      const adminUser = '00000000-0000-4000-8000-0000000000a7'
      const adminDevice = randomUUID()
      const deskUser = '00000000-0000-4000-8000-0000000000a8'
      const deskDevice = randomUUID()
      const doctorUser = '00000000-0000-4000-8000-0000000000a9'
      const doctorDevice = randomUUID()
      const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
      const desk = await bindDeviceToRole(pool, siteId, deskDevice, deskUser, 'MedicalSecretary')
      const doctor = await bindDeviceToRole(pool, siteId, doctorDevice, doctorUser, 'Physician')
      const storedEnd = async (user: string): Promise<string | null | undefined> => {
        const row = await pool.query<{ access_ends_on: string | null }>(
          'SELECT access_ends_on::text AS access_ends_on FROM facility_users WHERE site_id = $1 AND user_id = $2',
          [siteId, user],
        )
        // Keep a SQL NULL as null — `??` would turn it into undefined and hide "no last day".
        return row.rows[0] ? row.rows[0].access_ends_on : undefined
      }

      // HLC band 850+: the author-role replay case below owns 800–820 on this site.
      for (const [who, user, dev, role, hlc] of [
        [admin, adminUser, adminDevice, 'ItAdmin', '000000000000850:00001:dev-adm'],
        [desk, deskUser, deskDevice, 'MedicalSecretary', '000000000000851:00001:dev-desk'],
        [doctor, doctorUser, doctorDevice, 'Physician', '000000000000852:00001:dev-doc'],
      ] as const) {
        const recorded = await pushAs(who.token, who.personSession, dev, [
          userBootstrap(user, role, dev, hlc),
        ])
        expect(recorded.results[0]?.outcome).toBe('applied')
      }

      // The desk extends the physician's last day: refused.
      const forged = await pushAs(desk.token, desk.personSession, deskDevice, [
        change(
          'User',
          doctorUser,
          deskUser,
          deskDevice,
          'update',
          2,
          '000000000000853:00001:dev-desk',
          { accessEndsOn: '2099-06-30' },
          'system',
        ),
      ])
      expect(forged.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })
      expect(await storedEnd(doctorUser)).toBeNull()

      // The physician pushes their own date further: refused.
      const own = await pushAs(doctor.token, doctor.personSession, doctorDevice, [
        change(
          'User',
          doctorUser,
          doctorUser,
          doctorDevice,
          'update',
          2,
          '000000000000854:00001:dev-doc',
          { accessEndsOn: '2099-12-31' },
          'system',
        ),
      ])
      expect(own.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })

      // An administrator sets, moves and clears the day: applied.
      const set = await pushAs(admin.token, admin.personSession, adminDevice, [
        change(
          'User',
          doctorUser,
          adminUser,
          adminDevice,
          'update',
          2,
          '000000000000855:00001:dev-adm',
          { accessEndsOn: '2099-06-30' },
          'system',
        ),
      ])
      expect(set.results[0]?.outcome).toBe('applied')
      expect(await storedEnd(doctorUser)).toBe('2099-06-30')

      const moved = await pushAs(admin.token, admin.personSession, adminDevice, [
        change(
          'User',
          doctorUser,
          adminUser,
          adminDevice,
          'update',
          3,
          '000000000000856:00001:dev-adm',
          { accessEndsOn: '2099-12-31' },
          'system',
        ),
      ])
      expect(moved.results[0]?.outcome).toBe('applied')
      expect(await storedEnd(doctorUser)).toBe('2099-12-31')

      const cleared = await pushAs(admin.token, admin.personSession, adminDevice, [
        change(
          'User',
          doctorUser,
          adminUser,
          adminDevice,
          'update',
          4,
          '000000000000857:00001:dev-adm',
          { accessEndsOn: null },
          'system',
        ),
      ])
      expect(cleared.results[0]?.outcome).toBe('applied')
      expect(await storedEnd(doctorUser)).toBeNull()
    })

    it('replay path: an author role is read from the account, never from the replicated User', async () => {
      assertReady(token, 'token')
      const author = '00000000-0000-4000-8000-0000000000f4'
      const adminUser = '00000000-0000-4000-8000-0000000000f5'
      const adminDevice = randomUUID()
      const patientId = '00000000-0000-4000-8000-0000000000f6'
      const { token: adminToken, personSession: adminPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )
      // The author's replicated `User` says Physician, but the server holds no account for them: the
      // replay must not trust the entity's `role` in place of the missing account.
      await pushAs(adminToken, adminPerson, adminDevice, [
        userBootstrap(adminUser, 'ItAdmin', adminDevice, '000000000000800:00001:dev-adm'),
        userBootstrap(author, 'Physician', adminDevice, '000000000000801:00001:dev-adm'),
      ])

      // A demographic update by that author, racing ahead of its base: parked retryable.
      const update = change(
        'Patient',
        patientId,
        author,
        adminDevice,
        'update',
        2,
        '000000000000820:00001:dev-adm',
        { familyName: 'REWRITTEN' },
        'demographic',
      )
      const parked = await pushAs(adminToken, adminPerson, adminDevice, [update])
      expect(parked.results[0]?.reason).toBe('update_without_base')
      await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'Patient',
          patientId,
          adminUser,
          adminDevice,
          'create',
          1,
          '000000000000810:00001:dev-adm',
          { familyName: 'ORIGINAL' },
          'demographic',
        ),
      ])

      // No account, no role: the replay keeps the change parked (retryable), and nothing lands.
      const requeue = await createApp(pool).request(`/api/v1/sync/review/${update.changeId}/requeue`, {
        method: 'POST',
        headers: syncAuthHeaders(adminToken, adminPerson),
      })
      expect(requeue.status).toBe(200)
      const out = (await requeue.json()) as { outcome: string; reason?: string }
      expect(out.outcome).toBe('review')
      expect(out.reason).toBe('unknown_author')
      const pulled = await createApp(pool).request('/api/v1/sync/entities/Patient', {
        headers: syncAuthHeaders(adminToken, adminPerson),
      })
      const body = (await pulled.json()) as { entities: { id: string; familyName?: string }[] }
      expect(body.entities.find((e) => e.id === patientId)?.familyName).toBe('ORIGINAL')
    })

    it('push path: a per-user REVOKE of prescription:write parks a Physician’s Prescription', async () => {
      // /push is directly callable, so an administrative revoke enforced only in the browser would
      // let a restricted Physician still push the very entity the revoke forbids. The server
      // subtracts the pushing user's stored UserPolicy revokes.
      assertReady(token, 'token')
      const drUser = '00000000-0000-4000-8000-0000000000d1'
      const drDevice = randomUUID()
      const adminUser = '00000000-0000-4000-8000-0000000000d2'
      const adminDevice = randomUUID()
      const patientId = '00000000-0000-4000-8000-0000000000ff'
      const { token: drToken, personSession: drPerson } = await bindDeviceToRole(
        pool,
        siteId,
        drDevice,
        drUser,
        'Physician',
      )
      const { token: adminToken, personSession: adminPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )
      // Author both User entities (the author gate needs them).
      await pushAs(drToken, drPerson, drDevice, [
        userBootstrap(drUser, 'Physician', drDevice, '000000000000400:00001:dev-dr'),
      ])
      await pushAs(adminToken, adminPerson, adminDevice, [
        userBootstrap(adminUser, 'ItAdmin', adminDevice, '000000000000401:00001:dev-ad'),
      ])

      const rx = (id: string, hlc: string): WireChange =>
        change('Prescription', id, drUser, drDevice, 'create', 1, hlc, { patientId, status: 'active' })

      // CONTROL: with NO revoke in force, the Physician's Prescription applies — the guard must not
      // block a legitimate write.
      const before = await pushAs(drToken, drPerson, drDevice, [
        rx('00000000-0000-4000-8000-0000000000d3', '000000000000410:00001:dev-dr'),
      ])
      expect(before.results[0]?.outcome).toBe('applied')

      // An admin (user:manage) revokes prescription:write from the Physician. UserPolicy id === userId.
      const policy = await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'UserPolicy',
          drUser,
          adminUser,
          adminDevice,
          'create',
          1,
          '000000000000420:00001:dev-ad',
          {
            userId: drUser,
            grant: [],
            revoke: ['prescription:write'],
          },
        ),
      ])
      expect(policy.results[0]?.outcome).toBe('applied')

      // THE ORACLE: a new Prescription from the same Physician is now PARKED forbidden_role. Reverting
      // the server to the base-role-only check (canWriteEntity) makes this apply — the bug.
      const parked = await pushAs(drToken, drPerson, drDevice, [
        rx('00000000-0000-4000-8000-0000000000d4', '000000000000430:00001:dev-dr'),
      ])
      expect(parked.results[0]?.outcome).toBe('review')
      expect(parked.results[0]?.reason).toBe('forbidden_role')

      // PRECISION: superseding the policy with an UNRELATED revoke lets prescriptions through again —
      // the guard subtracts the exact permission, not a blanket block. Also proves a CLEARED-then-changed
      // revoke is read live (no stale enforcement).
      await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'UserPolicy',
          drUser,
          adminUser,
          adminDevice,
          'update',
          2,
          '000000000000440:00001:dev-ad',
          {
            userId: drUser,
            grant: [],
            revoke: ['billing:manage'],
          },
        ),
      ])
      const after = await pushAs(drToken, drPerson, drDevice, [
        rx('00000000-0000-4000-8000-0000000000d6', '000000000000450:00001:dev-dr'),
      ])
      expect(after.results[0]?.outcome).toBe('applied')
    })

    it('pull path: a per-user REVOKE of clinical:read refuses Encounter pull for a Physician', async () => {
      // Mirror of the write-path revoke oracle: /entities is directly callable, so a revoke
      // enforced only in the browser would still deliver PHI. The server subtracts UserPolicy.
      // IDs in the 0xa* band — the 0xf* band is taken by the role-forge cases above.
      assertReady(token, 'token')
      const drUser = '00000000-0000-4000-8000-0000000000a1'
      const drDevice = randomUUID()
      const adminUser = '00000000-0000-4000-8000-0000000000a2'
      const adminDevice = randomUUID()
      const { token: drToken, personSession: drPerson } = await bindDeviceToRole(
        pool,
        siteId,
        drDevice,
        drUser,
        'Physician',
      )
      const { token: adminToken, personSession: adminPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )
      await pushAs(drToken, drPerson, drDevice, [
        userBootstrap(drUser, 'Physician', drDevice, '000000000000510:00001:dev-dr'),
      ])
      await pushAs(adminToken, adminPerson, adminDevice, [
        userBootstrap(adminUser, 'ItAdmin', adminDevice, '000000000000511:00001:dev-ad'),
      ])

      const open = await createApp(pool).request('/api/v1/sync/entities/Encounter', {
        headers: syncAuthHeaders(drToken, drPerson),
      })
      expect(open.status).toBe(200)

      await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'UserPolicy',
          drUser,
          adminUser,
          adminDevice,
          'create',
          1,
          '000000000000520:00001:dev-ad',
          {
            userId: drUser,
            grant: [],
            revoke: ['clinical:read'],
          },
        ),
      ])

      const denied = await createApp(pool).request('/api/v1/sync/entities/Encounter', {
        headers: syncAuthHeaders(drToken, drPerson),
      })
      expect(denied.status).toBe(403)
      expect(await denied.json()).toMatchObject({ code: 'auth.role_required' })

      const summary = await createApp(pool).request('/api/v1/sync/summary', {
        headers: syncAuthHeaders(drToken, drPerson),
      })
      expect(summary.status).toBe(200)
      const body = (await summary.json()) as { maxHlcByType: Record<string, string> }
      expect(body.maxHlcByType.Encounter).toBeUndefined()
    })

    it('push path: a Cashier cannot forge a payment reversal; an ItAdmin can (CAI-06)', async () => {
      // `billing:manage` collects; writing direction:'reversal' needs `billing:reverse`.
      // /push is directly callable, so the till must not land a crafted reversal on the journal.
      assertReady(token, 'token')
      const cashierUser = '00000000-0000-4000-8000-0000000000e1'
      const cashierDevice = randomUUID()
      const adminUser = '00000000-0000-4000-8000-0000000000e2'
      const adminDevice = randomUUID()
      const invoiceId = '00000000-0000-4000-8000-0000000000e6'
      const collectionId = '00000000-0000-4000-8000-0000000000e3'
      const forgedReversalId = '00000000-0000-4000-8000-0000000000e4'
      const adminReversalId = '00000000-0000-4000-8000-0000000000e5'
      const patientId = '00000000-0000-4000-8000-0000000000ff'
      const { token: cashierToken, personSession: cashierPerson } = await bindDeviceToRole(
        pool,
        siteId,
        cashierDevice,
        cashierUser,
        'Cashier',
      )
      const { token: adminToken, personSession: adminPerson } = await bindDeviceToRole(
        pool,
        siteId,
        adminDevice,
        adminUser,
        'ItAdmin',
      )

      await pushAs(cashierToken, cashierPerson, cashierDevice, [
        userBootstrap(cashierUser, 'Cashier', cashierDevice, '000000000000500:00001:dev-csh'),
      ])
      await pushAs(adminToken, adminPerson, adminDevice, [
        userBootstrap(adminUser, 'ItAdmin', adminDevice, '000000000000501:00001:dev-adm'),
      ])

      // CONTROL: ordinary collection (direction:'in') from the till applies — billing:manage.
      const collected = await pushAs(cashierToken, cashierPerson, cashierDevice, [
        change(
          'Payment',
          collectionId,
          cashierUser,
          cashierDevice,
          'create',
          1,
          '000000000000510:00001:dev-csh',
          {
            invoiceId,
            patientId,
            method: 'cash',
            direction: 'in',
            amountXof: 2000,
            receivedAt: '2026-10-06T10:00:00Z',
            receiptNo: 'R-2026-P01-000001',
          },
          'financial',
        ),
      ])
      expect(collected.results[0]?.outcome).toBe('applied')

      // FORGE: same Cashier pushes a reversal row. Parked, terminal — nothing lands.
      const forge = await pushAs(cashierToken, cashierPerson, cashierDevice, [
        change(
          'Payment',
          forgedReversalId,
          cashierUser,
          cashierDevice,
          'create',
          1,
          '000000000000520:00001:dev-csh',
          {
            invoiceId,
            patientId,
            method: 'cash',
            direction: 'reversal',
            amountXof: 2000,
            receivedAt: '2026-10-06T10:05:00Z',
            reversalOf: collectionId,
            notes: 'forged till reversal',
            receiptNo: 'R-2026-P01-000002',
          },
          'financial',
        ),
      ])
      expect(forge.results[0]?.outcome).toBe('review')
      expect(forge.results[0]?.reason).toBe('forbidden_field')
      const { rows: forgedRows } = await pool.query(
        'SELECT 1 FROM entities WHERE site_id = $1 AND entity_type = $2 AND id = $3',
        [siteId, 'Payment', forgedReversalId],
      )
      expect(forgedRows).toHaveLength(0)

      // An ItAdmin session (holds billing:reverse) performs a legitimate reversal → applied.
      const released = await pushAs(adminToken, adminPerson, adminDevice, [
        change(
          'Payment',
          adminReversalId,
          adminUser,
          adminDevice,
          'create',
          1,
          '000000000000530:00001:dev-adm',
          {
            invoiceId,
            patientId,
            method: 'cash',
            direction: 'reversal',
            amountXof: 2000,
            receivedAt: '2026-10-06T10:10:00Z',
            reversalOf: collectionId,
            notes: 'Erreur de saisie',
            receiptNo: 'R-2026-P01-000003',
          },
          'financial',
        ),
      ])
      expect(released.results[0]?.outcome).toBe('applied')
      const { rows: adminRows } = await pool.query(
        'SELECT 1 FROM entities WHERE site_id = $1 AND entity_type = $2 AND id = $3',
        [siteId, 'Payment', adminReversalId],
      )
      expect(adminRows).toHaveLength(1)
    })
  })
})
