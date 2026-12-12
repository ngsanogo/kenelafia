/**
 * Central journal admin surface: permission gate, filters, CSV export, and the
 * journal.view / journal.export rows written on successful consultation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type { WireChange } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { insertAccessAuditRow, type AccessAuditRowInput } from '../audit/accessAuditDigest.js'
import { withTenant } from '../db/db.js'
import {
  TEST_MAIN_USER,
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
} from '../sync/testHelpers.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

type SignedInSite = Awaited<ReturnType<typeof seedSignedInSite>>

interface Session {
  token: string
  personSession: string
}

/**
 * A facility whose Physician (`TEST_MAIN_USER`, no `admin:access`) is signed in on one workstation
 * and whose ItAdmin (`admin:access`) is signed in on another.
 */
async function facilityWithAdmin(): Promise<{
  site: SignedInSite
  physician: Session
  admin: Session & { userId: string }
}> {
  const site = await seedSignedInSite(pool)
  const adminUserId = randomUUID()
  const admin = await bindDeviceToRole(pool, site.siteId, randomUUID(), adminUserId, 'ItAdmin')
  return {
    site,
    physician: { token: site.token, personSession: site.personSession },
    admin: { ...admin, userId: adminUserId },
  }
}

/**
 * One entry of the facility's central journal, by its Physician unless `entry` names another
 * person, written as the server writes them.
 */
function journalEntry(
  site: SignedInSite,
  entry: Pick<AccessAuditRowInput, 'action' | 'targetType' | 'targetId' | 'at'> &
    Partial<
      Pick<AccessAuditRowInput, 'userId' | 'changedFields' | 'userIdAttested' | 'authoritativeUserId'>
    >,
): AccessAuditRowInput {
  const userId = entry.userId ?? TEST_MAIN_USER
  return {
    id: randomUUID(),
    siteId: site.siteId,
    deviceId: site.deviceId,
    userIdAttested: 'attested',
    authoritativeUserId: userId,
    emergency: false,
    reason: null,
    changedFields: null,
    ...entry,
    userId,
  }
}

async function seedJournal(site: SignedInSite, entries: AccessAuditRowInput[]): Promise<void> {
  await withTenant(pool, site.siteId, async (client) => {
    for (const entry of entries) await insertAccessAuditRow(client, entry)
  })
}

async function getAudit(session: Session, path = ''): Promise<Response> {
  return createApp(pool).request(`/api/v1/facility/access-audit${path}`, {
    headers: syncAuthHeaders(session.token, session.personSession),
  })
}

/** How many `action` rows `userId` left in the facility's central journal. */
async function journalRows(siteId: string, action: string, userId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM access_audit
     WHERE site_id = $1 AND action = $2 AND user_id = $3`,
    [siteId, action, userId],
  )
  return Number(rows[0].n)
}

describe('GET /facility/access-audit (PostgreSQL)', () => {
  it('REFUSES the journal to a clinician without admin:access', async () => {
    const { physician } = await facilityWithAdmin()

    const res = await getAudit(physician)

    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('auth.role_required')
  })

  it('answers the administrator only the entries matching both the action and the record filter, never a reason', async () => {
    const { site, admin } = await facilityWithAdmin()
    const patientId = randomUUID()
    await seedJournal(site, [
      journalEntry(site, {
        action: 'view-record',
        targetType: 'Patient',
        targetId: patientId,
        at: '2026-06-01T10:00:00.000Z',
      }),
      // The same record under another action, and the same action on another record: each filter
      // has an entry that only it excludes.
      journalEntry(site, {
        action: 'entity.update',
        targetType: 'Patient',
        targetId: patientId,
        at: '2026-06-02T10:00:00.000Z',
        changedFields: ['phone'],
      }),
      journalEntry(site, {
        action: 'view-record',
        targetType: 'Patient',
        targetId: randomUUID(),
        at: '2026-06-03T10:00:00.000Z',
      }),
    ])

    const res = await getAudit(admin, `?action=view-record&targetId=${patientId}`)

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      recent: { action: string; targetId: string | null; changedFields: string[] | null }[]
      hasMore: boolean
    }
    expect(body.recent).toEqual([
      expect.objectContaining({ action: 'view-record', targetId: patientId }),
    ])
    expect(JSON.stringify(body)).not.toContain('reason')
  })

  it('names the signed-in person beside the declared author of a mismatch, in the list and the CSV', async () => {
    const { site, admin } = await facilityWithAdmin()
    const declared = randomUUID()
    const signedIn = randomUUID()
    const patientId = randomUUID()
    await seedJournal(site, [
      journalEntry(site, {
        userId: declared,
        userIdAttested: 'mismatch',
        authoritativeUserId: signedIn,
        action: 'view-record',
        targetType: 'Patient',
        targetId: patientId,
        at: '2026-06-01T10:00:00.000Z',
      }),
    ])

    const list = await getAudit(admin, `?targetId=${patientId}`)
    const body = (await list.json()) as { recent: unknown[] }
    expect(body.recent).toEqual([
      expect.objectContaining({
        userId: declared,
        attested: 'mismatch',
        authoritativeUserId: signedIn,
      }),
    ])

    const csv = await (await getAudit(admin, `/export?targetId=${patientId}`)).text()
    const [header, row] = csv.trim().split('\n')
    const column = header.split(',').indexOf('authoritativeUserId')
    // Last, so a reader of the older columns by position still finds them.
    expect(column).toBe(header.split(',').length - 1)
    expect(row.split(',')[column]).toContain(signedIn)
  })

  it('reads every entry once, page after page, when a push wrote them at the same instant', async () => {
    const { site, admin } = await facilityWithAdmin()
    const written = Array.from({ length: 7 }, (_, i) =>
      journalEntry(site, {
        action: 'entity.create',
        targetType: 'FormResponse',
        targetId: randomUUID(),
        // Six at one instant, so that each cut falls among them, and one older.
        at: i < 6 ? '2026-06-02T10:00:00.000Z' : '2026-06-01T10:00:00.000Z',
      }),
    )
    await seedJournal(site, written)

    const read: string[] = []
    let more = true
    while (more && read.length <= written.length) {
      const last = read.at(-1)
      const res = await getAudit(
        admin,
        `?action=entity.create&limit=2${last ? `&beforeId=${last}` : ''}`,
      )
      expect(res.status).toBe(200)
      const page = (await res.json()) as { recent: { id: string }[]; hasMore: boolean }
      read.push(...page.recent.map((e) => e.id))
      more = page.hasMore
    }

    expect([...read].sort()).toEqual(written.map((e) => e.id).sort())
    expect(read.at(-1)).toBe(written[6].id)
  })

  it('answers nothing after an entry of another facility', async () => {
    const { site, admin } = await facilityWithAdmin()
    const other = await facilityWithAdmin()
    const at = '2026-06-02T10:00:00.000Z'
    const mine = journalEntry(site, { action: 'view-record', targetType: null, targetId: null, at })
    const theirs = journalEntry(other.site, {
      action: 'view-record',
      targetType: null,
      targetId: null,
      at: '2026-06-03T10:00:00.000Z',
    })
    await seedJournal(site, [mine])
    await seedJournal(other.site, [theirs])

    const res = await getAudit(admin, `?action=view-record&beforeId=${theirs.id}`)

    expect(((await res.json()) as { recent: unknown[] }).recent).toEqual([])
  })

  it('journals the administrator’s read as one journal.view row', async () => {
    const { site, admin } = await facilityWithAdmin()

    const res = await getAudit(admin)

    expect(res.status).toBe(200)
    expect(await journalRows(site.siteId, 'journal.view', admin.userId)).toBe(1)
  })

  it('REFUSES the CSV export to a clinician without admin:access', async () => {
    const { physician } = await facilityWithAdmin()

    const res = await getAudit(physician, '/export')

    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('auth.role_required')
  })

  it('exports only the entries matching the filter as CSV, with no credential in it', async () => {
    const { site, admin } = await facilityWithAdmin()
    await seedJournal(site, [
      journalEntry(site, {
        action: 'view-record',
        targetType: 'Patient',
        targetId: randomUUID(),
        at: '2026-06-01T10:00:00.000Z',
      }),
      journalEntry(site, {
        userId: admin.userId,
        action: 'entity.create',
        targetType: 'FormResponse',
        targetId: randomUUID(),
        at: '2026-07-01T10:00:00.000Z',
        changedFields: ['answers'],
      }),
    ])

    const res = await getAudit(admin, '/export?action=entity.create')

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/text\/csv/)
    const csv = await res.text()
    expect(csv).toContain('entity.create')
    expect(csv).toContain('FormResponse')
    expect(csv).toContain('answers')
    expect(csv).not.toContain('view-record')
    expect(csv).not.toMatch(/password|Bearer |salt/i)
  })

  it('a cell that starts like a formula is exported as text, so no spreadsheet runs it', async () => {
    const { site, admin } = await facilityWithAdmin()
    await seedJournal(site, [
      journalEntry(site, {
        action: 'entity.create',
        targetType: '=HYPERLINK("http://x","click")',
        targetId: randomUUID(),
        at: '2026-06-01T10:00:00.000Z',
      }),
    ])

    const res = await getAudit(admin, '/export?action=entity.create')

    expect(res.status).toBe(200)
    const csv = await res.text()
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""click"")"`)
    expect(csv).not.toContain(',=')
  })

  it('journals the administrator’s export as one journal.export row', async () => {
    const { site, admin } = await facilityWithAdmin()

    const res = await getAudit(admin, '/export')

    expect(res.status).toBe(200)
    expect(await journalRows(site.siteId, 'journal.export', admin.userId)).toBe(1)
  })

  it('rejects a malformed filter with a validation problem naming it', async () => {
    const { admin } = await facilityWithAdmin()

    const res = await getAudit(admin, '?userId=not-a-uuid')

    expect(res.status).toBe(400)
    const body = (await res.json()) as { code?: string; errors?: { field: string; code: string }[] }
    expect(body.code).toBe('validation.failed')
    expect(body.errors).toEqual([{ field: 'userId', code: 'validation.invalid_uuid_v4' }])
  })
})

describe('the central journal of a push (PostgreSQL)', () => {
  /**
   * HLC stamps for one workstation, strictly increasing from the server's present: apply parks a
   * stamp that is implausible against its own clock.
   */
  function workstationClock(deviceId: string): () => string {
    const start = Date.now()
    let tick = 0
    return () => {
      tick++
      return `${String(start + tick).padStart(15, '0')}:00001:${deviceId.slice(0, 8)}`
    }
  }

  /** A change the signed-in Physician's workstation pushes for one entity. */
  function wireChange(
    site: SignedInSite,
    change: {
      changeId?: string
      entityType: 'User' | 'Patient' | 'FormResponse'
      category: WireChange['category']
      op: WireChange['op']
      entityId: string
      version: number
      hlc: string
      changedFields: string[]
      fields: Record<string, unknown>
    },
  ): WireChange {
    return {
      changeId: change.changeId ?? randomUUID(),
      entityType: change.entityType,
      entityId: change.entityId,
      category: change.category,
      op: change.op,
      version: change.version,
      baseVersion: change.version === 1 ? null : change.version - 1,
      hlc: change.hlc,
      deviceId: site.deviceId,
      siteId: site.siteId,
      authorId: TEST_MAIN_USER,
      wallClock: new Date().toISOString(),
      changedFields: change.changedFields,
      patch: {
        id: change.entityId,
        kind: change.entityType,
        siteId: site.siteId,
        version: change.version,
        updatedAtHlc: change.hlc,
        deletedAt: null,
        del: 0,
        ...change.fields,
      },
    }
  }

  /**
   * The Physician's own replicated `User` record. The server applies nothing a person authored
   * before their `User` has synced (`unknown_author`), so it leads the workstation's first push.
   */
  function authorRecord(site: SignedInSite, hlc: string): WireChange {
    return wireChange(site, {
      entityType: 'User',
      category: 'system',
      op: 'create',
      entityId: TEST_MAIN_USER,
      version: 1,
      hlc,
      changedFields: ['name', 'role'],
      fields: { name: 'Main Physician', role: 'Physician', username: 'main-medecin' },
    })
  }

  async function push(site: SignedInSite, changes: WireChange[]): Promise<Response> {
    return createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: syncAuthHeaders(site.token, site.personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ siteId: site.siteId, deviceId: site.deviceId, changes }),
    })
  }

  async function outcomes(res: Response): Promise<string[]> {
    return ((await res.json()) as { results: { outcome: string }[] }).results.map((r) => r.outcome)
  }

  async function journalOf(siteId: string, targetId: string, action: string) {
    const { rows } = await pool.query<{
      target_type: string
      request_id: string
      changed_fields: string[] | null
      reason: string | null
    }>(
      `SELECT target_type, request_id::text, changed_fields, reason
       FROM access_audit
       WHERE site_id = $1 AND target_id = $2 AND action = $3`,
      [siteId, targetId, action],
    )
    return rows
  }

  it('journals Patient create in the same push transaction (field names only)', async () => {
    const site = await seedSignedInSite(pool)
    const clock = workstationClock(site.deviceId)
    const patientId = randomUUID()
    const changeId = randomUUID()

    const res = await push(site, [
      authorRecord(site, clock()),
      wireChange(site, {
        changeId,
        entityType: 'Patient',
        category: 'demographic',
        op: 'create',
        entityId: patientId,
        version: 1,
        hlc: clock(),
        changedFields: ['familyName', 'givenName', 'passwordHash'],
        fields: { familyName: 'Diallo', givenName: 'Awa' },
      }),
    ])

    expect(res.status).toBe(200)
    expect(await outcomes(res)).toEqual(['applied', 'applied'])
    const rows = await journalOf(site.siteId, patientId, 'entity.create')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.target_type).toBe('Patient')
    expect(rows[0]?.request_id).toBe(changeId)
    expect(rows[0]?.changed_fields).toEqual(['familyName', 'givenName'])
    expect(rows[0]?.changed_fields).not.toContain('passwordHash')
  })

  it('journals a form answer as entity.create, like a patient record', async () => {
    const site = await seedSignedInSite(pool)
    const clock = workstationClock(site.deviceId)
    const responseId = randomUUID()

    const res = await push(site, [
      authorRecord(site, clock()),
      wireChange(site, {
        entityType: 'FormResponse',
        category: 'clinical',
        op: 'create',
        entityId: responseId,
        version: 1,
        hlc: clock(),
        changedFields: ['formCode', 'answers'],
        fields: { patientId: randomUUID(), formCode: 'anc-visit', answers: { weight: 62 } },
      }),
    ])

    expect(await outcomes(res)).toEqual(['applied', 'applied'])
    expect(
      (await journalOf(site.siteId, responseId, 'entity.create')).map((r) => r.target_type),
    ).toEqual(['FormResponse'])
  })

  it('journals Patient phone clear as entity.update (field names only — rectification proof)', async () => {
    // Art. 16 path: a cleared optional identity field must leave a central journal row that names
    // the field without storing the old phone value.
    const site = await seedSignedInSite(pool)
    const clock = workstationClock(site.deviceId)
    const patientId = randomUUID()
    const updateId = randomUUID()
    const wrongPhone = '00761122'
    const created = await push(site, [
      authorRecord(site, clock()),
      wireChange(site, {
        entityType: 'Patient',
        category: 'demographic',
        op: 'create',
        entityId: patientId,
        version: 1,
        hlc: clock(),
        changedFields: ['family', 'given', 'phone'],
        fields: { family: 'Keita', given: ['Moussa'], phone: wrongPhone },
      }),
    ])

    const res = await push(site, [
      wireChange(site, {
        changeId: updateId,
        entityType: 'Patient',
        category: 'demographic',
        op: 'update',
        entityId: patientId,
        version: 2,
        hlc: clock(),
        changedFields: ['phone'],
        fields: { phone: '' },
      }),
    ])

    expect(created.status).toBe(200)
    expect(await outcomes(created)).toEqual(['applied', 'applied'])
    expect(res.status).toBe(200)
    expect(await outcomes(res)).toEqual(['applied'])
    const rows = await journalOf(site.siteId, patientId, 'entity.update')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.target_type).toBe('Patient')
    expect(rows[0]?.request_id).toBe(updateId)
    expect(rows[0]?.changed_fields).toEqual(['phone'])
    expect(rows[0]?.reason).toBeNull()
    // No PHI in the journal row — the cleared number must not appear anywhere on it.
    expect(JSON.stringify(rows[0])).not.toContain(wrongPhone)
  })
})
