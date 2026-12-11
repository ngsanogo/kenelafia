/**
 * Integration proof for the access_audit tamper-evidence digest.
 *
 * Runs the REAL insert path (POST /api/v1/sync/audit through the app) so route wiring, auth and the
 * digest write are all exercised, then confronts the journal with `verifyAccessAuditIntegrity`. The
 * threat model is a writer BELOW the application — the database owner — so tampering and deletion are
 * simulated with the superuser test pool (which bypasses the column grants and RLS the app role is
 * bound by), exactly as `payloadRekey.test.ts` proves the app role CANNOT do these things.
 *
 * Needs PostgreSQL: `requireDatabase` throws if absent, so this fails rather than passing empty.
 */
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { verifyAccessAuditIntegrity } from './accessAuditIntegrity.js'
import { insertAccessAuditRow } from './accessAuditDigest.js'
import { bootSyncApiFixture, TEST_MAIN_USER } from '../sync/testHelpers.js'
import { syncAuthHeaders } from '../sync/testHelpers.js'

describe('access_audit integrity digest (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-audit-integrity-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
  })

  afterAll(async () => {
    await pool?.end()
  })

  // A clean journal per test: the sync-api DB is shared and the suite reuses one site, so each
  // scenario starts from zero and can assert EXACT counts. Superuser deletes bypass the app role's
  // no-DELETE grant on the digest table (which is the whole point of that grant).
  beforeEach(async () => {
    await pool.query('DELETE FROM access_audit_digest WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM access_audit WHERE site_id = $1', [siteId])
  })

  const auditEvent = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    at: new Date().toISOString(),
    userId: TEST_MAIN_USER,
    action: 'view-record',
    targetType: 'Patient',
    targetId: randomUUID(),
    ...over,
  })

  const postAudit = (events: unknown[]) =>
    createApp(pool).request('/api/v1/sync/audit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...syncAuthHeaders(token, personSession),
      },
      body: JSON.stringify({ events }),
    })

  const verify = (opts?: { now?: Date; retentionDays?: number }) =>
    withTenant(pool, siteId, (client) => verifyAccessAuditIntegrity(client, siteId, opts))

  const digestCount = async (): Promise<number> => {
    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM access_audit_digest WHERE site_id = $1',
      [siteId],
    )
    return Number(rows[0].n)
  }

  it('the application role can neither rewrite nor delete a digest', async () => {
    await postAudit([auditEvent()])

    // Each refusal awaited as it is made: a second statement started early can be refused before
    // anything awaits it, and Node reports that as an unhandled rejection.
    await expect(
      withTenant(pool, siteId, (client) =>
        client.query(`UPDATE access_audit_digest SET digest = 'forged' WHERE site_id = $1`, [siteId]),
      ),
    ).rejects.toThrow(/permission denied/i)
    await expect(
      withTenant(pool, siteId, (client) =>
        client.query('DELETE FROM access_audit_digest WHERE site_id = $1', [siteId]),
      ),
    ).rejects.toThrow(/permission denied/i)
    expect(await digestCount()).toBe(1)
  })

  it('writes exactly one digest per accepted event, and verify confirms them all', async () => {
    const res = await postAudit([auditEvent(), auditEvent(), auditEvent()])
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ accepted: 3 })

    expect(await digestCount()).toBe(3)
    const report = await verify()
    expect(report.digestsChecked).toBe(3)
    expect(report.verified).toBe(3)
    expect(report.tampered).toEqual([])
    expect(report.deleted).toEqual([])
    expect(report.undigested).toBe(0)
  })

  it('does not write a digest for a conflicting re-send (idempotent), and stays verified', async () => {
    const ev = auditEvent()
    expect((await postAudit([ev])).status).toBe(200)
    // Same id again: ON CONFLICT DO NOTHING returns no row, so no second digest is written.
    expect((await postAudit([ev])).status).toBe(200)
    expect(await digestCount()).toBe(1)
    expect((await verify()).verified).toBe(1)
  })

  it('flags a directly-altered row as TAMPERED, naming its id', async () => {
    const ev = auditEvent({ action: 'view-record' })
    await postAudit([ev])
    // The database owner rewrites a covered field. `action` is not the app role's to change
    // (only `reason` is) — this is the out-of-band write the digest exists to catch.
    await pool.query('UPDATE access_audit SET action = $1 WHERE id = $2', ['export', ev.id])

    const report = await verify()
    expect(report.verified).toBe(0)
    expect(report.tampered.map((f) => f.id)).toEqual([ev.id])
    expect(report.deleted).toEqual([])
  })

  it('flags a deleted recent row as DELETED (orphan digest), naming its id', async () => {
    const ev = auditEvent()
    await postAudit([ev])
    await pool.query('DELETE FROM access_audit WHERE id = $1', [ev.id])

    const report = await verify()
    // The digest survives (app role has no DELETE on it), so the deletion is not silent.
    expect(await digestCount()).toBe(1)
    expect(report.verified).toBe(0)
    expect(report.deleted.map((f) => f.id)).toEqual([ev.id])
    expect(report.tampered).toEqual([])
    expect(report.reaped).toBe(0)
  })

  it('classifies an AGED orphan as reaped, not tampering (legitimate retention)', async () => {
    const ev = auditEvent()
    await postAudit([ev])
    // Simulate a retention reap: age the digest past the window, then remove the audit row. The old
    // orphan must read as `reaped`, or every retention run would raise a false tamper alarm.
    await pool.query("UPDATE access_audit_digest SET at = now() - interval '800 days' WHERE id = $1", [
      ev.id,
    ])
    await pool.query('DELETE FROM access_audit WHERE id = $1', [ev.id])

    const report = await verify() // default retention window (730 days)
    expect(report.reaped).toBe(1)
    expect(report.deleted).toEqual([])
    expect(report.tampered).toEqual([])
  })

  it('does NOT flag a row whose reason was re-encrypted — reason is excluded from the digest', async () => {
    const ev = auditEvent({ action: 'break-glass', emergency: true, reason: 'cardiac arrest' })
    await postAudit([ev])
    // A key rotation legitimately rewrites `reason`'s ciphertext. If the
    // digest covered `reason`, this would read as tampering — the exact false positive the exclusion
    // prevents. Prove verify stays green after the reason bytes change.
    await pool.query('UPDATE access_audit SET reason = $1 WHERE id = $2', [
      'a-different-envelope',
      ev.id,
    ])

    const report = await verify()
    expect(report.verified).toBe(1)
    expect(report.tampered).toEqual([])
  })

  it('insertAccessAuditRow (single owner) writes the row AND its digest; a conflicting id writes neither twice', async () => {
    const id = randomUUID()
    const row = {
      id,
      siteId,
      deviceId,
      userId: TEST_MAIN_USER,
      userIdAttested: 'attested',
      authoritativeUserId: TEST_MAIN_USER,
      action: 'export',
      targetType: 'DataFeed',
      targetId: null,
      emergency: false,
      reason: null,
      at: new Date(),
    }
    const first = await withTenant(pool, siteId, (client) => insertAccessAuditRow(client, row))
    expect(first?.id).toBe(id)
    // The pair is atomic: the row came back AND its digest exists, so verify agrees.
    expect(await digestCount()).toBe(1)
    expect((await verify()).verified).toBe(1)

    // Same id: ON CONFLICT DO NOTHING → null, and NO second digest (the pair stays 1:1, idempotent).
    const second = await withTenant(pool, siteId, (client) => insertAccessAuditRow(client, row))
    expect(second).toBeNull()
    expect(await digestCount()).toBe(1)
  })

  it('reports an audit row with no digest as undigested, dating it', async () => {
    // A row written before this verifier existed (or one an insert path forgot to digest), inserted
    // straight into the journal.
    const id = randomUUID()
    const at = new Date('2026-01-15T08:00:00.000Z')
    await pool.query(
      `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
       VALUES ($1, $2, $3, $4, 'view-record', $5)`,
      [id, siteId, deviceId, TEST_MAIN_USER, at.toISOString()],
    )

    const report = await verify()
    expect(report.undigested).toBe(1)
    expect(report.undigestedNewestAt).toBe(at.toISOString())
    // It carries no digest, so it is neither verified nor flagged as tampered/deleted.
    expect(report.digestsChecked).toBe(0)
    expect(report.tampered).toEqual([])
  })
})
