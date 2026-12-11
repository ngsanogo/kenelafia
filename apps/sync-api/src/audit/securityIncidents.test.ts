/**
 * Security incident register over HTTP + PostgreSQL: open, list, progress, close, tenant-confined.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type { SecurityIncident } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from '../sync/testHelpers.js'

describe('security incident register', () => {
  let pool: pg.Pool
  const siteId = `test-site-inc-${randomUUID().slice(0, 8)}`
  const otherSite = `test-site-inc-other-${randomUUID().slice(0, 8)}`
  const adminUser = randomUUID()
  const deskUser = randomUUID()
  const otherAdmin = randomUUID()
  let admin = { token: '', personSession: '' }
  let desk = { token: '', personSession: '' }
  let other = { token: '', personSession: '' }

  const call = (method: string, path: string, who = admin, body?: unknown) =>
    createApp(pool).request(`/api/v1/facility${path}`, {
      method,
      headers: syncAuthHeaders(who.token, who.personSession, { 'Content-Type': 'application/json' }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  const open = async (who = admin, extra: Record<string, unknown> = {}) => {
    const res = await call('POST', '/security-incidents', who, {
      severity: 'high',
      category: 'loss_or_theft',
      summary: 'A workstation was reported lost at the front desk.',
      ...extra,
    })
    return res
  }

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId: randomUUID() })
    pool = boot.pool
    admin = await bindDeviceToRole(pool, siteId, randomUUID(), adminUser, 'ItAdmin')
    desk = await bindDeviceToRole(pool, siteId, randomUUID(), deskUser, 'MedicalSecretary')
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status) VALUES ($1, 'Autre', 'AUT', 'active')`,
      [otherSite],
    )
    other = await bindDeviceToRole(pool, otherSite, randomUUID(), otherAdmin, 'ItAdmin')
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('opens an incident, lists it newest first with the playbook, and journals it', async () => {
    const res = await open()
    expect(res.status).toBe(201)
    const created = (await res.json()) as { incident: SecurityIncident; playbook: string }
    expect(created.incident).toMatchObject({
      status: 'open',
      severity: 'high',
      category: 'loss_or_theft',
      openedBy: adminUser,
      closedAt: null,
    })
    expect(created.playbook).toBe('docs/compliance/data-breach-procedure.md')

    const second = (await (await open(admin, { severity: 'low', category: 'other' })).json()) as {
      incident: SecurityIncident
    }
    const list = (await (await call('GET', '/security-incidents')).json()) as {
      incidents: SecurityIncident[]
      playbook: string
    }
    expect(list.playbook).toBe('docs/compliance/data-breach-procedure.md')
    expect(list.incidents.map((i) => i.incidentId).slice(0, 2)).toEqual([
      second.incident.incidentId,
      created.incident.incidentId,
    ])
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM access_audit
        WHERE site_id = $1 AND action = 'security-incident.open' AND target_id = $2`,
      [siteId, created.incident.incidentId],
    )
    expect(Number(rows[0]?.n)).toBe(1)
  })

  it('moves forward, stamps the closure, journals each step, and then refuses every edit', async () => {
    const { incident } = (await (await open()).json()) as { incident: SecurityIncident }
    const id = incident.incidentId

    const contained = await call('PATCH', `/security-incidents/${id}`, admin, {
      status: 'contained',
      severity: 'critical',
    })
    expect(contained.status).toBe(200)
    expect(((await contained.json()) as { incident: SecurityIncident }).incident).toMatchObject({
      status: 'contained',
      severity: 'critical',
      closedAt: null,
    })

    const backwards = await call('PATCH', `/security-incidents/${id}`, admin, { status: 'open' })
    expect(backwards.status).toBe(409)
    expect(((await backwards.json()) as { code: string }).code).toBe('incident.invalid_transition')

    const closed = await call('PATCH', `/security-incidents/${id}`, admin, {
      status: 'closed',
      summary: 'Device found and wiped; no unauthorised access seen.',
    })
    expect(closed.status).toBe(200)
    const closedBody = ((await closed.json()) as { incident: SecurityIncident }).incident
    expect(closedBody.status).toBe('closed')
    expect(closedBody.closedAt).not.toBeNull()

    const edit = await call('PATCH', `/security-incidents/${id}`, admin, { summary: 'rewritten' })
    expect(edit.status).toBe(409)
    expect(((await edit.json()) as { code: string }).code).toBe('incident.closed')

    const { rows } = await pool.query<{ action: string }>(
      `SELECT action FROM access_audit WHERE site_id = $1 AND target_id = $2 ORDER BY received_at, at`,
      [siteId, id],
    )
    expect(rows.map((r) => r.action)).toEqual([
      'security-incident.open',
      'security-incident.update',
      'security-incident.close',
    ])
  })

  it('confines a facility to its own register: another facility sees and edits nothing of it', async () => {
    const { incident } = (await (await open()).json()) as { incident: SecurityIncident }
    const foreignList = (await (await call('GET', '/security-incidents', other)).json()) as {
      incidents: SecurityIncident[]
    }
    expect(foreignList.incidents.map((i) => i.incidentId)).not.toContain(incident.incidentId)
    const foreignEdit = await call('PATCH', `/security-incidents/${incident.incidentId}`, other, {
      status: 'closed',
    })
    expect(foreignEdit.status).toBe(404)
    const stillOpen = await pool.query<{ status: string }>(
      `SELECT status FROM security_incidents WHERE site_id = $1 AND incident_id = $2`,
      [siteId, incident.incidentId],
    )
    expect(stillOpen.rows[0]?.status).toBe('open')
  })

  it('validates strictly and refuses a role without the governance right', async () => {
    expect((await open(desk)).status).toBe(403)
    expect((await call('GET', '/security-incidents', desk)).status).toBe(403)
    expect((await open(admin, { severity: 'catastrophic' })).status).toBe(400)
    expect((await open(admin, { category: 'gossip' })).status).toBe(400)
    expect((await open(admin, { summary: '   ' })).status).toBe(400)
    expect((await open(admin, { summary: 'x'.repeat(1001) })).status).toBe(400)
    const { incident } = (await (await open()).json()) as { incident: SecurityIncident }
    expect((await call('PATCH', `/security-incidents/${incident.incidentId}`, admin, {})).status).toBe(
      400,
    )
    expect(
      (await call('PATCH', `/security-incidents/${incident.incidentId}`, admin, { opened_by: 'x' }))
        .status,
    ).toBe(400)
    expect(
      (await call('PATCH', '/security-incidents/not-a-uuid', admin, { status: 'closed' })).status,
    ).toBe(400)
    expect(
      (await call('PATCH', `/security-incidents/${randomUUID()}`, admin, { status: 'closed' })).status,
    ).toBe(404)
  })
})
