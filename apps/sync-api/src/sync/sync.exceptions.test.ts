import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword } from '@kenelafia/api-contract'
import type { PushChangesRequest, Role, SyncStatusResponse, WireChange } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from './testHelpers.js'

/**
 * A person's exceptions (`UserPolicy`) on the server, by the rule the workstation applies: what
 * someone was given the right to do reaches their colleagues, and what was withdrawn is closed on
 * `/push`, which anyone holding a device token can call (ADR 0015).
 */
describe('a person’s exceptions (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  let clock = 600

  beforeAll(async () => {
    pool = (await bootSyncApiFixture({ siteId, deviceId: randomUUID() })).pool
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function join(role: Role) {
    const userId = randomUUID()
    const deviceId = randomUUID()
    const bound = await bindDeviceToRole(pool, siteId, deviceId, userId, role)

    const write = (
      entityType: WireChange['entityType'],
      entityId: string,
      fields: Record<string, unknown>,
      version = 1,
    ): WireChange => {
      const hlc = `${String(++clock).padStart(15, '0')}:00001:dev-x`
      return {
        changeId: randomUUID(),
        entityType,
        entityId,
        category: entityType === 'Payment' ? 'financial' : 'system',
        op: version === 1 ? 'create' : 'update',
        version,
        baseVersion: version === 1 ? null : version - 1,
        hlc,
        deviceId,
        siteId,
        authorId: userId,
        wallClock: '2026-10-06T10:00:00Z',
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
    /** Pushes as this person: what became of the change, or why it was set aside. */
    const push = async (change: WireChange): Promise<string | undefined> => {
      const res = await createApp(pool).request('/api/v1/sync/push', {
        method: 'POST',
        headers: syncAuthHeaders(bound.token, bound.personSession, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ siteId, deviceId, changes: [change] } satisfies PushChangesRequest),
      })
      expect(res.status).toBe(200)
      const { results } = (await res.json()) as { results: { outcome: string; reason?: string }[] }
      return results[0]?.reason ?? results[0]?.outcome
    }
    /** Saves an account of the facility, the way the workstation does (`POST /facility/users`). */
    const saveAccount = async (about: string, as: Role): Promise<string> => {
      const res = await createApp(pool).request('/api/v1/facility/users', {
        method: 'POST',
        headers: syncAuthHeaders(bound.token, bound.personSession, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          userId: about,
          username: `wire-${about.slice(-6)}`,
          name: as,
          role: as,
          passwordHash: await hashPassword('Mangue-Verte-47!'),
        }),
      })
      return res.ok ? 'saved' : ((await res.json()) as { code: string }).code
    }
    const request = (path: string, method = 'GET') =>
      createApp(pool).request(`/api/v1/sync/${path}`, {
        method,
        headers: syncAuthHeaders(bound.token, bound.personSession),
      })

    const payment = (fields: Record<string, unknown> = {}) =>
      write('Payment', randomUUID(), {
        invoiceId: randomUUID(),
        patientId: randomUUID(),
        method: 'cash',
        direction: 'in',
        amountXof: 2000,
        receivedAt: '2026-10-06T10:00:00Z',
        receiptNo: `R-2026-P01-${randomUUID().slice(0, 6)}`,
        ...fields,
      })
    /** One policy per person, under the person's own id. */
    const policy = (about: string, version: number, fields: Record<string, unknown>) =>
      write('UserPolicy', about, { userId: about, grant: [], revoke: [], ...fields }, version)

    const visit = (id: string, version: number, fields: Record<string, unknown>) =>
      write('Encounter', id, fields, version)

    await push(write('User', userId, { name: role, role, username: `wire-${userId.slice(-6)}` }))
    return { userId, push, request, payment, policy, saveAccount, visit }
  }

  it('takes in what a person given the till collects, until the exception is lifted', async () => {
    const [admin, nurse] = [await join('ItAdmin'), await join('Nurse')]
    expect(await nurse.push(nurse.payment())).toBe('forbidden_role')

    const given = admin.policy(nurse.userId, 1, { grant: ['billing:manage'] })
    expect(await admin.push(given)).toBe('applied')
    expect(await nurse.push(nurse.payment())).toBe('applied')
    // Collecting is not reversing, which stays with the role.
    expect(await nurse.push(nurse.payment({ direction: 'reversal' }))).toBe('forbidden_field')

    const lifted = admin.policy(nurse.userId, 2, {
      grant: ['billing:manage'],
      deletedAt: '2026-10-07T08:00:00Z',
      del: 1,
    })
    expect(await admin.push(lifted)).toBe('applied')
    expect(await nurse.push(nurse.payment())).toBe('forbidden_role')
  })

  it('lets nobody write their own exceptions, nor a grant carry administration', async () => {
    const [admin, nurse] = [await join('ItAdmin'), await join('Nurse')]
    const mine = { grant: ['billing:manage'] }
    expect(await nurse.push(nurse.policy(nurse.userId, 1, mine))).toBe('forbidden_role')
    expect(await nurse.push(nurse.payment())).toBe('forbidden_role')

    await admin.push(admin.policy(nurse.userId, 1, { grant: ['user:manage', 'admin:sync'] }))
    expect(await nurse.push(nurse.policy(nurse.userId, 2, mine))).toBe('forbidden_role')
    expect((await nurse.request('review')).status).toBe(403)
  })

  it('gives the till to nobody who cannot read it, and opens no reading', async () => {
    const [admin, support] = [await join('ItAdmin'), await join('TechnicalSupport')]
    await admin.push(admin.policy(support.userId, 1, { grant: ['billing:read', 'billing:manage'] }))
    expect(await support.push(support.payment())).toBe('forbidden_role')
    expect((await support.request('entities/Invoice')).status).toBe(403)
  })

  it('closes a privileged field to the person whose right was withdrawn', async () => {
    const [admin, other] = [await join('ItAdmin'), await join('ItAdmin')]
    expect(await other.push(other.payment({ direction: 'reversal' }))).toBe('applied')
    await admin.push(admin.policy(other.userId, 1, { revoke: ['billing:reverse'] }))
    expect(await other.push(other.payment({ direction: 'reversal' }))).toBe('forbidden_field')
    expect(await other.push(other.payment())).toBe('applied')
  })

  it('closes the accounts and the counters of the facility to whoever lost that right', async () => {
    const [admin, other] = [await join('ItAdmin'), await join('ItAdmin')]
    const counters = async () => {
      const status = (await (await other.request('status')).json()) as SyncStatusResponse
      return Object.keys(status.entityCounts).length > 0
    }
    expect(await other.saveAccount(randomUUID(), 'Nurse')).toBe('saved')
    expect(await counters()).toBe(true)

    await admin.push(admin.policy(other.userId, 1, { revoke: ['user:manage', 'admin:sync'] }))
    expect(await other.saveAccount(randomUUID(), 'Nurse')).toBe('auth.role_required')
    expect(await other.saveAccount(admin.userId, 'Nurse')).toBe('auth.role_required')
    expect(await counters()).toBe(false)
    // Their own account stays theirs, at the role they hold.
    expect(await other.saveAccount(other.userId, 'Physician')).toBe('auth.role_change_forbidden')
    expect(await other.saveAccount(other.userId, 'ItAdmin')).toBe('saved')
  })

  it('keeps a visit sensitive for whoever may not open sensitive visits', async () => {
    const [admin, doctor, nurse] = [await join('ItAdmin'), await join('Physician'), await join('Nurse')]
    await admin.push(admin.policy(nurse.userId, 1, { revoke: ['clinical:read:sensitive'] }))
    const id = randomUUID()
    const opened = {
      patientId: randomUUID(),
      type: { text: 'Consultation générale' },
      status: 'in-progress',
      periodStart: '2026-10-06T10:00:00Z',
      sensitive: false,
    }
    expect(await nurse.push(nurse.visit(id, 1, opened))).toBe('applied')
    expect(await nurse.push(nurse.visit(id, 2, { sensitive: true }))).toBe('applied')
    expect(await nurse.push(nurse.visit(id, 3, { sensitive: false }))).toBe('forbidden_field')
    expect(await nurse.push(nurse.visit(id, 3, { status: 'finished' }))).toBe('applied')
    expect(await doctor.push(doctor.visit(id, 4, { sensitive: false }))).toBe('applied')
  })

  it('stops with the module, and judges the replay by the exceptions of the moment', async () => {
    const [admin, nurse] = [await join('ItAdmin'), await join('Nurse')]
    await admin.push(admin.policy(nurse.userId, 1, { grant: ['billing:manage'] }))

    const { rows } = await pool.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
      siteId,
    ])
    const setConfig = (config: unknown) =>
      pool.query('UPDATE sites SET config = $2::jsonb WHERE id = $1', [siteId, JSON.stringify(config)])
    const [kept, refused] = [nurse.payment(), nurse.payment()]
    await setConfig({ moduleEntitlements: 'explicit', moduleFlags: { record: true } })
    try {
      expect(await nurse.push(kept)).toBe('module_disabled')
      expect(await nurse.push(refused)).toBe('module_disabled')
    } finally {
      await setConfig(rows[0]?.config)
    }

    const replay = async (change: WireChange) => {
      const res = await admin.request(`review/${change.changeId}/requeue`, 'POST')
      const { outcome, reason } = (await res.json()) as { outcome: string; reason?: string }
      return reason ?? outcome
    }
    expect(await replay(kept)).toBe('applied')
    await admin.push(admin.policy(nurse.userId, 2, { grant: [] }))
    expect(await replay(refused)).toBe('forbidden_role')
  })
})
