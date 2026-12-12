import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type {
  PersonSubjectRequest,
  SubjectRequest,
  SubjectRequestFulfilment,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { loadPatientIdentities, upsertPatientIdentity } from '../crypto/identityVault.js'
import { requireIdentityKeyring } from '../config.js'
import { decryptPayload, encryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import {
  ecosystemLoginRateLimiter,
  ecosystemReadRateLimiter,
  ecosystemWriteRateLimiter,
} from '../runtime/rateLimit.js'
import { linkMembership, linkPatient } from '../ecosystem/service.js'
import { ECOSYSTEM_SESSION_HEADER } from '../ecosystem/session.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from '../sync/testHelpers.js'

/** Data-subject requests over HTTP: open/refuse/fulfil, merge-aware copy & erasure, account delete. */

const KEYRING = singleKeyring('test-payload-secret-min32-characters!!')
const PASSWORD = 'SecurePass2024!'
const HLC = '0000000300:0000:dev'
const STAFF = { userId: randomUUID(), deviceId: randomUUID() }

function problemCode(body: unknown): string {
  if (typeof body !== 'object' || body === null || !('code' in body)) return ''
  return typeof body.code === 'string' ? body.code : ''
}

describe('data-subject requests', () => {
  let pool: pg.Pool
  const siteId = `test-site-rights-${randomUUID().slice(0, 8)}`
  const otherSite = `test-site-rights-other-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  const adminUser = randomUUID()
  const deskUser = randomUUID()
  const workAccounts: string[] = []
  let admin = { token: '', personSession: '' }
  let desk = { token: '', personSession: '' }
  const logins: string[] = []

  const app = () => createApp(pool)
  const adminHeaders = (extra: Record<string, string> = {}) =>
    syncAuthHeaders(admin.token, admin.personSession, { 'Content-Type': 'application/json', ...extra })

  /** Encrypted at rest with `subject_id`, as the push path stores. */
  async function store(
    id: string,
    kind: string,
    payload: Record<string, unknown>,
    subjectId: string | null,
    opts: { deleted?: boolean; raw?: Record<string, unknown> } = {},
  ): Promise<void> {
    const stored = opts.raw ?? encryptPayload(KEYRING, siteId, { id, version: 1, ...payload })
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at, subject_id)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7)`,
      [id, siteId, kind, JSON.stringify(stored), HLC, opts.deleted ? new Date() : null, subjectId],
    )
  }

  async function patient(readableId: string, extra: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID()
    await store(id, 'Patient', { readableId, family: 'Synthetic', given: ['Test'], ...extra }, id, {
      deleted: Boolean(extra.mergedInto),
    })
    return id
  }

  /** Clinical stub in `entities`, identity in the vault. */
  async function vaultPatient(identity: Record<string, unknown>): Promise<string> {
    const id = randomUUID()
    await store(id, 'Patient', { bloodGroup: 'O' }, id)
    await withTenant(pool, siteId, (client) =>
      upsertPatientIdentity(client, siteId, id, identity, requireIdentityKeyring()),
    )
    return id
  }

  async function encounter(patientId: string): Promise<string> {
    const id = randomUUID()
    await store(id, 'Encounter', { patientId, status: 'finished', periodStart: '2026-09-01' }, patientId)
    return id
  }

  async function open(kind: string, patientId: unknown, headers = adminHeaders()): Promise<Response> {
    return app().request('/api/v1/facility/subject-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind, patientId }),
    })
  }

  async function fulfil(requestId: string): Promise<Response> {
    return app().request(`/api/v1/facility/subject-requests/${requestId}/fulfill`, {
      method: 'POST',
      headers: adminHeaders(),
    })
  }

  async function auditRows(action: string, targetId: string): Promise<{ user_id: string }[]> {
    const { rows } = await pool.query<{ user_id: string }>(
      `SELECT a.user_id FROM access_audit a
         JOIN access_audit_digest d ON d.id = a.id
        WHERE a.action = $1 AND a.target_id = $2`,
      [action, targetId],
    )
    return rows
  }

  async function requestRow(
    requestId: string,
  ): Promise<{ status: string; last_attempt_complete: boolean | null }> {
    const { rows } = await pool.query<{ status: string; last_attempt_complete: boolean | null }>(
      `SELECT status, last_attempt_complete FROM subject_requests WHERE request_id = $1`,
      [requestId],
    )
    return rows[0]
  }

  async function register(displayName: string): Promise<{ login: string; session: string; id: string }> {
    const login = `rights-${randomUUID().slice(0, 8)}`
    logins.push(login)
    const res = await app().request('/api/v1/ecosystem/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login, password: PASSWORD, displayName }),
    })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { session: string; person: { id: string } }
    return { login, session: body.session, id: body.person.id }
  }

  const personHeaders = (session: string) => ({
    'Content-Type': 'application/json',
    [ECOSYSTEM_SESSION_HEADER]: session,
  })

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    admin = await bindDeviceToRole(pool, siteId, randomUUID(), adminUser, 'ItAdmin')
    desk = await bindDeviceToRole(pool, siteId, randomUUID(), deskUser, 'MedicalSecretary')
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status)
       VALUES ($1, 'Autre cabinet', 'AUT', 'active')`,
      [otherSite],
    )
  })

  beforeEach(() => {
    ecosystemLoginRateLimiter.reset()
    ecosystemReadRateLimiter.reset()
    ecosystemWriteRateLimiter.reset()
  })

  afterAll(async () => {
    if (pool) await pool.query(`DELETE FROM persons WHERE login LIKE 'rights-%'`)
    await pool?.end()
  })

  describe('staff open a request', () => {
    it('opens one per record and kind, names the record by its number, and audits it', async () => {
      const pid = await patient('CSK-R00001')
      const first = await open('access', pid)
      expect(first.status).toBe(201)
      const opened = (await first.json()) as { created: boolean; request: SubjectRequest }
      expect(opened.created).toBe(true)
      expect(opened.request).toMatchObject({
        kind: 'access',
        status: 'received',
        recordNumber: 'CSK-R00001',
        requestedBy: 'staff',
        requestedByName: 'ItAdmin',
        closedAt: null,
      })
      expect(await auditRows('subject-request.open', opened.request.requestId)).toEqual([
        { user_id: adminUser },
      ])

      const again = await open('access', pid)
      expect(again.status).toBe(200)
      const twin = (await again.json()) as { created: boolean; request: SubjectRequest }
      expect(twin.created).toBe(false)
      expect(twin.request.requestId).toBe(opened.request.requestId)
      expect(await auditRows('subject-request.open', opened.request.requestId)).toHaveLength(1)
    })

    it('refuses a record that does not exist here, a malformed id, and an account deletion', async () => {
      const unknown = await open('erasure', randomUUID())
      expect(unknown.status).toBe(404)
      expect(problemCode(await unknown.json())).toBe('subject.not_found')

      const malformed = await open('access', 'CSK-000042')
      expect(malformed.status).toBe(400)

      const pid = await patient('CSK-R00002')
      const account = await open('account_deletion', pid)
      expect(account.status).toBe(403)
      expect(problemCode(await account.json())).toBe('subject.account_deletion_patient_only')

      const garbage = await open('everything', pid)
      expect(garbage.status).toBe(400)
    })

    it('needs the patient:delete permission', async () => {
      const pid = await patient('CSK-R00003')
      const denied = await open(
        'access',
        pid,
        syncAuthHeaders(desk.token, desk.personSession, { 'Content-Type': 'application/json' }),
      )
      expect(denied.status).toBe(403)
    })
  })

  describe('list and refuse', () => {
    it('lists newest first with numbers and filers, and refuses once, audited', async () => {
      const pid = await patient('CSK-R00010')
      const opened = (await (await open('erasure', pid)).json()) as { request: SubjectRequest }
      const id = opened.request.requestId

      const listed = await app().request('/api/v1/facility/subject-requests', {
        headers: adminHeaders(),
      })
      expect(listed.status).toBe(200)
      const { requests } = (await listed.json()) as { requests: SubjectRequest[] }
      expect(requests[0]).toMatchObject({ requestId: id, kind: 'erasure', recordNumber: 'CSK-R00010' })

      const refuse = () =>
        app().request(`/api/v1/facility/subject-requests/${id}/refuse`, {
          method: 'POST',
          headers: adminHeaders(),
        })
      const refused = await refuse()
      expect(refused.status).toBe(200)
      const body = (await refused.json()) as { request: SubjectRequest }
      expect(body.request).toMatchObject({ status: 'refused', closedByName: 'ItAdmin' })
      expect(body.request.closedAt).not.toBeNull()
      expect(await auditRows('subject-request.refuse', id)).toEqual([{ user_id: adminUser }])

      const twice = await refuse()
      expect(twice.status).toBe(409)
      expect(problemCode(await twice.json())).toBe('subject.request_not_open')
      expect(await auditRows('subject-request.refuse', id)).toHaveLength(1)

      const missing = await app().request(`/api/v1/facility/subject-requests/${randomUUID()}/refuse`, {
        method: 'POST',
        headers: adminHeaders(),
      })
      expect(missing.status).toBe(404)
      expect(problemCode(await missing.json())).toBe('subject.request_not_found')

      const live = await pool.query('SELECT purged_at FROM entities WHERE site_id = $1 AND id = $2', [
        siteId,
        pid,
      ])
      expect(live.rows[0].purged_at).toBeNull()
    })
  })

  describe('honouring an access request', () => {
    it('copies the whole merge family and journals the export', async () => {
      const survivor = await patient('CSK-R00020')
      const duplicate = await patient('CSK-R00021', { mergedInto: survivor })
      const ownVisit = await encounter(survivor)
      const absorbedVisit = await encounter(duplicate)
      const stranger = await patient('CSK-R00029')
      const strangerVisit = await encounter(stranger)

      const opened = (await (await open('access', survivor)).json()) as { request: SubjectRequest }
      const res = await fulfil(opened.request.requestId)
      expect(res.status).toBe(200)
      const body = (await res.json()) as SubjectRequestFulfilment
      expect(body.complete).toBe(true)
      expect(body.request.status).toBe('fulfilled')
      expect(body.request.closedByName).toBe('ItAdmin')
      expect(body.access?.unreadableRows).toBe(0)
      expect([...(body.access?.recordIds ?? [])].sort()).toEqual([survivor, duplicate].sort())
      const ids = body.access?.entities.map((row) => row.id) ?? []
      expect(ids).toEqual(expect.arrayContaining([survivor, duplicate, ownVisit, absorbedVisit]))
      expect(ids).not.toContain(stranger)
      expect(ids).not.toContain(strangerVisit)
      const patientRow = body.access?.entities.find((row) => row.id === survivor)
      expect(patientRow?.payload.readableId).toBe('CSK-R00020')

      expect(await auditRows('subject-access-export', survivor)).toEqual([{ user_id: adminUser }])
      expect(await auditRows('subject-request.fulfil', opened.request.requestId)).toHaveLength(1)

      const again = await fulfil(opened.request.requestId)
      expect(again.status).toBe(409)
      expect(problemCode(await again.json())).toBe('subject.request_not_open')
    })

    it('rejoins the identity vault: the copy carries the person’s own name and contacts', async () => {
      const id = await vaultPatient({ family: 'VaultFamily', phone: '+221007000000' })
      const opened = (await (await open('access', id)).json()) as { request: SubjectRequest }
      const body = (await (await fulfil(opened.request.requestId)).json()) as SubjectRequestFulfilment
      const row = body.access?.entities.find((e) => e.id === id)
      expect(row?.payload.family).toBe('VaultFamily')
      expect(row?.payload.phone).toBe('+221007000000')
      expect(row?.payload.bloodGroup).toBe('O')
    })

    it('a copy started from a merged duplicate still covers the survivor', async () => {
      const survivor = await patient('CSK-R00030')
      const duplicate = await patient('CSK-R00031', { mergedInto: survivor })
      const visit = await encounter(survivor)
      const opened = (await (await open('access', duplicate)).json()) as { request: SubjectRequest }
      const body = (await (await fulfil(opened.request.requestId)).json()) as SubjectRequestFulfilment
      expect(body.complete).toBe(true)
      expect(body.access?.entities.map((row) => row.id)).toEqual(
        expect.arrayContaining([survivor, duplicate, visit]),
      )
    })

    it('keeps the request open, and says so, when a row of the record cannot be read', async () => {
      const pid = await patient('CSK-R00040')
      await encounter(pid)
      // Unencrypted payload — server refuses to decrypt it.
      await store(randomUUID(), 'Encounter', {}, pid, { raw: { patientId: pid, tampered: true } })

      const opened = (await (await open('access', pid)).json()) as { request: SubjectRequest }
      const res = await fulfil(opened.request.requestId)
      expect(res.status).toBe(200)
      const body = (await res.json()) as SubjectRequestFulfilment
      expect(body.complete).toBe(false)
      expect(body.access?.unreadableRows).toBe(1)
      expect(body.request).toMatchObject({ status: 'received', lastAttemptComplete: false })
      expect(body.request.lastAttemptAt).not.toBeNull()
      // Export is journaled even when the request stays open as incomplete.
      expect(await auditRows('subject-access-export', pid)).toHaveLength(1)
      expect(await auditRows('subject-request.fulfil', opened.request.requestId)).toHaveLength(0)
    })
  })

  describe('honouring an erasure request', () => {
    it('erases every merged record, detaches the account, and closes the request once', async () => {
      const survivor = await patient('CSK-R00050')
      const duplicate = await patient('CSK-R00051', { mergedInto: survivor })
      const ownVisit = await encounter(survivor)
      const absorbedVisit = await encounter(duplicate)
      const person = await register('Erasure Patient')
      expect(
        (await linkPatient(pool, siteId, { login: person.login, patientId: survivor }, STAFF)).ok,
      ).toBe(true)

      const opened = (await (await open('erasure', survivor)).json()) as { request: SubjectRequest }
      const res = await fulfil(opened.request.requestId)
      expect(res.status).toBe(200)
      const body = (await res.json()) as SubjectRequestFulfilment
      expect(body.complete).toBe(true)
      expect(body.request.status).toBe('fulfilled')
      expect(body.request.recordNumber).toBeNull()
      expect([...(body.erasure?.erasedRecordIds ?? [])].sort()).toEqual([survivor, duplicate].sort())
      expect(body.erasure?.purgedEntities).toBe(4)

      for (const id of [survivor, duplicate, ownVisit, absorbedVisit]) {
        const { rows } = await pool.query<{ purged_at: Date | null; payload: Record<string, unknown> }>(
          'SELECT purged_at, payload FROM entities WHERE site_id = $1 AND id = $2',
          [siteId, id],
        )
        expect(rows[0].purged_at).not.toBeNull()
        const clear = decryptPayload(KEYRING, siteId, rows[0].payload)
        expect(clear.family).toBeUndefined()
        expect(clear.readableId).toBeUndefined()
      }
      // Tombstone keeps `mergedInto` so later family walks still find the duplicate.
      const dupRow = await pool.query<{ payload: Record<string, unknown> }>(
        'SELECT payload FROM entities WHERE site_id = $1 AND id = $2',
        [siteId, duplicate],
      )
      expect(decryptPayload(KEYRING, siteId, dupRow.rows[0].payload).mergedInto).toBe(survivor)

      expect(await auditRows('subject-erasure', survivor)).toHaveLength(1)
      expect(await auditRows('subject-erasure', duplicate)).toHaveLength(1)
      expect(await auditRows('subject-request.fulfil', opened.request.requestId)).toHaveLength(1)
      const links = await pool.query(
        'SELECT 1 FROM patient_links WHERE site_id = $1 AND patient_id = $2',
        [siteId, survivor],
      )
      expect(links.rowCount).toBe(0)

      const again = await fulfil(opened.request.requestId)
      expect(again.status).toBe(409)
      const reopened = await open('access', survivor)
      expect(reopened.status).toBe(404)
    })

    it('removes the identity vault row with the record', async () => {
      const id = await vaultPatient({ family: 'ToErase' })
      const opened = (await (await open('erasure', id)).json()) as { request: SubjectRequest }
      const body = (await (await fulfil(opened.request.requestId)).json()) as SubjectRequestFulfilment
      expect(body.complete).toBe(true)
      const left = await withTenant(pool, siteId, (client) =>
        loadPatientIdentities(client, siteId, [id], requireIdentityKeyring()),
      )
      expect(left.size).toBe(0)
    })

    it('keeps the request open while an attachment file survives, and retries that file', async () => {
      const pid = await patient('CSK-R00060')
      const attachmentId = randomUUID()
      await store(attachmentId, 'Attachment', { patientId: pid, contentType: 'image/png' }, pid)
      await pool.query(
        `INSERT INTO attachment_objects (site_id, attachment_id, object_key, sha256, size_bytes, content_type, status)
         VALUES ($1, $2, $3, 'abc', 10, 'image/png', 'verified')`,
        [siteId, attachmentId, `${siteId}/${attachmentId}/object`],
      )
      const opened = (await (await open('erasure', pid)).json()) as { request: SubjectRequest }

      // No object store in this suite — attachment stays unreachable.
      const first = (await (await fulfil(opened.request.requestId)).json()) as SubjectRequestFulfilment
      expect(first.complete).toBe(false)
      expect(first.erasure?.attachmentObjectsUnreachable).toBe(1)
      expect(first.request).toMatchObject({ status: 'received', lastAttemptComplete: false })
      expect(await requestRow(opened.request.requestId)).toMatchObject({ status: 'received' })

      // Retry must still chase the file after entity rows are purged.
      const second = (await (await fulfil(opened.request.requestId)).json()) as SubjectRequestFulfilment
      expect(second.complete).toBe(false)
      expect(second.erasure?.purgedEntities).toBe(0)
      expect(second.erasure?.attachmentObjectsUnreachable).toBe(1)
      expect(await auditRows('subject-request.fulfil', opened.request.requestId)).toHaveLength(0)
    })

    it('keeps the request open when a row of the record cannot be read', async () => {
      const pid = await patient('CSK-R00070')
      await store(randomUUID(), 'Encounter', {}, pid, { raw: { patientId: pid, tampered: true } })
      const opened = (await (await open('erasure', pid)).json()) as { request: SubjectRequest }
      const body = (await (await fulfil(opened.request.requestId)).json()) as SubjectRequestFulfilment
      expect(body.complete).toBe(false)
      expect(body.erasure?.unreadableRows).toBe(1)
      expect(body.request.status).toBe('received')
    })
  })

  describe('the person files from the account', () => {
    it('files a copy and an erasure where their record is, lists them, and is audited', async () => {
      const pid = await patient('CSK-R00080')
      const person = await register('Account Patient')
      expect((await linkPatient(pool, siteId, { login: person.login, patientId: pid }, STAFF)).ok).toBe(
        true,
      )

      const file = (kind: string, site = siteId) =>
        app().request('/api/v1/ecosystem/requests', {
          method: 'POST',
          headers: personHeaders(person.session),
          body: JSON.stringify({ kind, siteId: site }),
        })
      const access = await file('access')
      expect(access.status).toBe(201)
      const filed = (await access.json()) as { created: boolean; request: PersonSubjectRequest }
      expect(filed.request).toMatchObject({ kind: 'access', status: 'received', siteName: 'CSCOM Test' })
      expect(filed.request).not.toHaveProperty('patientId')
      expect(await auditRows('subject-request.open', filed.request.requestId)).toEqual([
        { user_id: person.id },
      ])
      expect((await file('access')).status).toBe(200)

      const staffOpened = (await (await open('erasure', pid)).json()) as { request: SubjectRequest }
      const erasure = await file('erasure')
      expect(erasure.status).toBe(200)
      const joined = (await erasure.json()) as { created: boolean; request: PersonSubjectRequest }
      expect(joined.request.requestId).toBe(staffOpened.request.requestId)

      const listed = await app().request('/api/v1/ecosystem/requests', {
        headers: personHeaders(person.session),
      })
      expect(listed.status).toBe(200)
      const mine = (await listed.json()) as { requests: PersonSubjectRequest[] }
      expect(mine.requests.map((row) => row.requestId).sort()).toEqual(
        [filed.request.requestId, staffOpened.request.requestId].sort(),
      )

      const staffView = (await (
        await app().request('/api/v1/facility/subject-requests', { headers: adminHeaders() })
      ).json()) as { requests: SubjectRequest[] }
      expect(staffView.requests.find((row) => row.requestId === filed.request.requestId)).toMatchObject({
        requestedBy: 'patient',
        requestedByName: null,
        recordNumber: 'CSK-R00080',
      })

      expect((await fulfil(filed.request.requestId)).status).toBe(200)
      const after = (await (
        await app().request('/api/v1/ecosystem/requests', { headers: personHeaders(person.session) })
      ).json()) as { requests: PersonSubjectRequest[] }
      const honoured = after.requests.find((row) => row.requestId === filed.request.requestId)
      expect(honoured?.status).toBe('fulfilled')
      expect(honoured?.closedAt).not.toBeNull()
    })

    it('asks for the whole file when the establishment keeps the person under two records', async () => {
      const person = await register('Two Records')
      const first = await patient('CSK-R00081')
      const second = await patient('CSK-R00082')
      const duplicate = await patient('CSK-R00083')
      for (const patientId of [first, second, duplicate]) {
        expect((await linkPatient(pool, siteId, { login: person.login, patientId }, STAFF)).ok).toBe(
          true,
        )
      }
      // Merged into the second since it was linked: one person, one request.
      const merged = { id: duplicate, version: 2, readableId: 'CSK-R00083', mergedInto: second }
      await pool.query(
        `UPDATE entities SET payload = $3, deleted_at = now() WHERE site_id = $1 AND id = $2`,
        [siteId, duplicate, JSON.stringify(encryptPayload(KEYRING, siteId, merged))],
      )
      const file = () =>
        app().request('/api/v1/ecosystem/requests', {
          method: 'POST',
          headers: personHeaders(person.session),
          body: JSON.stringify({ kind: 'erasure', siteId }),
        })
      const filed = async () =>
        (
          await pool.query<{ patient_id: string }>(
            `SELECT patient_id::text AS patient_id FROM subject_requests WHERE ecosystem_account_id = $1`,
            [person.id],
          )
        ).rows.map((row) => row.patient_id)

      expect((await file()).status).toBe(201)
      expect((await filed()).sort()).toEqual([first, second].sort())
      expect((await file()).status).toBe(200)
      expect(await filed()).toHaveLength(2)
    })

    it('cannot file with an establishment that does not know them', async () => {
      const person = await register('Stranger')
      for (const [kind, site] of [
        ['access', siteId],
        ['erasure', otherSite],
        ['account_deletion', otherSite],
        ['account_deletion', 'no-such-establishment'],
      ] as const) {
        const res = await app().request('/api/v1/ecosystem/requests', {
          method: 'POST',
          headers: personHeaders(person.session),
          body: JSON.stringify({ kind, siteId: site }),
        })
        expect(res.status).toBe(404)
        expect(problemCode(await res.json())).toBe('ecosystem.not_linked')
      }
      const none = await pool.query('SELECT 1 FROM subject_requests WHERE ecosystem_account_id = $1', [
        person.id,
      ])
      expect(none.rowCount).toBe(0)
    })
  })

  describe('deleting the account', () => {
    async function wiredPerson(): Promise<{
      person: { login: string; session: string; id: string }
      clinician: { id: string }
      record: string
    }> {
      const record = await patient(`CSK-R${randomUUID().slice(0, 5)}`)
      const person = await register('Account To Delete')
      const clinician = await register('Dr Grantee')
      const workAccount = randomUUID()
      workAccounts.push(workAccount)
      await pool.query(
        `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
         VALUES ($1, $2, $3, 'Dr Rights', 'Physician', '{}')`,
        [siteId, workAccount, `rights-doctor-${workAccount.slice(0, 8)}`],
      )
      expect(
        (await linkPatient(pool, siteId, { login: person.login, patientId: record }, STAFF)).ok,
      ).toBe(true)
      expect(
        (await linkMembership(pool, siteId, { login: person.login, facilityUserId: workAccount }, STAFF))
          .ok,
      ).toBe(true)
      await pool.query(
        `INSERT INTO chart_grants (id, patient_person_id, grantee_person_id, site_id) VALUES ($1, $2, $3, $4)`,
        [randomUUID(), person.id, clinician.id, siteId],
      )
      await pool.query(
        `INSERT INTO chart_access_requests (id, requester_person_id, patient_person_id, site_id)
         VALUES ($1, $2, $3, $4)`,
        [randomUUID(), clinician.id, person.id, siteId],
      )
      return { person, clinician, record }
    }

    async function remaining(personId: string): Promise<Record<string, number>> {
      const count = async (sql: string) => (await pool.query(sql, [personId])).rowCount ?? 0
      return {
        persons: await count('SELECT 1 FROM persons WHERE id = $1'),
        memberships: await count('SELECT 1 FROM person_memberships WHERE person_id = $1'),
        links: await count('SELECT 1 FROM patient_links WHERE person_id = $1'),
        grants: await count(
          'SELECT 1 FROM chart_grants WHERE patient_person_id = $1 OR grantee_person_id = $1',
        ),
        accessRequests: await count(
          'SELECT 1 FROM chart_access_requests WHERE patient_person_id = $1 OR requester_person_id = $1',
        ),
      }
    }

    it('staff honour the person’s request: the account and what hangs from it go, the record stays', async () => {
      const { person, record } = await wiredPerson()
      const filed = await app().request('/api/v1/ecosystem/requests', {
        method: 'POST',
        headers: personHeaders(person.session),
        body: JSON.stringify({ kind: 'account_deletion', siteId }),
      })
      expect(filed.status).toBe(201)
      const { request } = (await filed.json()) as { request: PersonSubjectRequest }

      const res = await fulfil(request.requestId)
      expect(res.status).toBe(200)
      const body = (await res.json()) as SubjectRequestFulfilment
      expect(body).toMatchObject({ complete: true, accountDeleted: true })
      expect(body.request).toMatchObject({ status: 'fulfilled', closedByName: 'ItAdmin' })
      expect(await remaining(person.id)).toEqual({
        persons: 0,
        memberships: 0,
        links: 0,
        grants: 0,
        accessRequests: 0,
      })
      expect(await auditRows('ecosystem.account_deleted', person.id)).toEqual([{ user_id: person.id }])
      expect(await auditRows('subject-request.fulfil', request.requestId)).toEqual([
        { user_id: adminUser },
      ])
      // Clinical record stays (erasure only); facility work account is the site's and stays.
      const kept = await pool.query('SELECT purged_at FROM entities WHERE site_id = $1 AND id = $2', [
        siteId,
        record,
      ])
      expect(kept.rows[0].purged_at).toBeNull()
      const user = await pool.query('SELECT 1 FROM facility_users WHERE site_id = $1 AND user_id = $2', [
        siteId,
        workAccounts[workAccounts.length - 1],
      ])
      expect(user.rowCount).toBe(1)
      const me = await app().request('/api/v1/ecosystem/me', { headers: personHeaders(person.session) })
      expect(me.status).toBe(401)
    })

    it('DELETE /me proves the password, deletes everything the account held, and audits it', async () => {
      const { person } = await wiredPerson()
      const filed = (await (
        await app().request('/api/v1/ecosystem/requests', {
          method: 'POST',
          headers: personHeaders(person.session),
          body: JSON.stringify({ kind: 'account_deletion', siteId }),
        })
      ).json()) as { request: PersonSubjectRequest }
      const del = (body?: unknown) =>
        app().request('/api/v1/ecosystem/me', {
          method: 'DELETE',
          headers: personHeaders(person.session),
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      expect((await del()).status).toBe(400)
      const wrong = await del({ password: 'not-the-password-1' })
      expect(wrong.status).toBe(401)
      expect(problemCode(await wrong.json())).toBe('auth.invalid_credentials')
      expect((await remaining(person.id)).persons).toBe(1)

      expect((await del({ password: PASSWORD })).status).toBe(204)
      expect(await remaining(person.id)).toEqual({
        persons: 0,
        memberships: 0,
        links: 0,
        grants: 0,
        accessRequests: 0,
      })
      expect(await auditRows('ecosystem.account_deleted', person.id)).toEqual([{ user_id: person.id }])
      expect(await requestRow(filed.request.requestId)).toMatchObject({ status: 'fulfilled' })

      const after = await app().request('/api/v1/ecosystem/requests', {
        headers: personHeaders(person.session),
      })
      expect(after.status).toBe(401)
    })
  })
})
