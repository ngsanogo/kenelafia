import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import { listFacilityAccessAudit } from '../facility/service.js'
import { bootSyncApiFixture } from './testHelpers.js'

describe('sync API (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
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

  /**
   * The CENTRAL access journal — the one with regulatory weight — had NO test at all, and no role
   * gate. Every other endpoint in app.ts posts `hasPermission(auth.role, …)`, and `/telemetry`
   * documents at length why IT is the exception; `/audit` had neither guard nor justification.
   */
  describe('POST /sync/audit — the central access journal', () => {
    const auditEvent = (over: Record<string, unknown> = {}) => ({
      id: `00000000-0000-4000-8000-${String(Date.now() % 1e12).padStart(12, '0')}`,
      at: new Date().toISOString(),
      userId: '00000000-0000-4000-8000-0000000000a0',
      action: 'read',
      ...over,
    })

    const postAudit = (events: unknown[], bearer = token) =>
      createApp(pool).request('/api/v1/sync/audit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
          ...(personSession ? { 'X-Person-Session': personSession } : {}),
        },
        body: JSON.stringify({ events }),
      })

    it('accepts a well-formed event from a workstation bound to a user', async () => {
      assertReady(token, 'token')
      const res = await postAudit([auditEvent()])
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ accepted: 1, rejected: 0 })
    })

    it('COUNTS what it actually wrote — `accepted` used to be the batch length', async () => {
      assertReady(token, 'token')
      // Second event is malformed (no action): it is skipped, and must NOT be reported as accepted.
      // A regulatory journal that declares itself complete while it is not is worse than none.
      const res = await postAudit([auditEvent(), auditEvent({ action: undefined })])
      expect(await res.json()).toMatchObject({ accepted: 1, rejected: 1 })
    })

    /**
     * With a person JWT the subject becomes the attester (`authoritative_user_id = jwt.sub`),
     * but a foreign-authored event is LABELLED `mismatch` and STORED, never dropped.
     * A regulatory journal on shared, intermittently-connected workstations routinely
     * flushes a clinician's reads under the NEXT person's session; rejecting those would
     * permanently erase the previous user's access trail. Completeness beats attestation-quality.
     */
    describe('identity attestation — person session binds authorship', () => {
      const boundUser = '00000000-0000-4000-8000-0000000000a0'
      let seq = 0
      const uniqueEvent = (over: Record<string, unknown> = {}) =>
        auditEvent({
          id: `00000000-0000-4000-8000-${String(700000000000 + seq++).padStart(12, '0')}`,
          ...over,
        })
      const attestationOf = async (id: string) => {
        const r = await pool.query<{ user_id_attested: string }>(
          'SELECT user_id_attested FROM access_audit WHERE id = $1',
          [id],
        )
        return r.rows[0]?.user_id_attested
      }
      const authoritativeOf = async (id: string) => {
        const r = await pool.query<{ authoritative_user_id: string | null }>(
          'SELECT authoritative_user_id FROM access_audit WHERE id = $1',
          [id],
        )
        return r.rows[0]?.authoritative_user_id
      }

      it('ATTESTED when the entry names the person JWT subject', async () => {
        assertReady(token, 'token')
        const ev = uniqueEvent({ userId: boundUser })
        expect((await postAudit([ev])).status).toBe(200)
        expect(await attestationOf(ev.id)).toBe('attested')
        expect(await authoritativeOf(ev.id)).toBe(boundUser)
      })

      it('STORES-AND-LABELS mismatch when the entry names someone else — never dropped', async () => {
        // Sabotage oracle: re-introducing a reject branch
        // (`if (ev.userId !== personUserId) { rejected++; continue }`) makes this fail: the event
        // would be `rejected: 1`, unstored, and the previous clinician's access record would be lost.
        assertReady(token, 'token')
        const ev = uniqueEvent({ userId: '00000000-0000-4000-8000-0000000000ff' })
        const res = await postAudit([ev])
        // Well-formed but foreign-authored: accepted (durably stored), NOT rejected, and counted as
        // unattested so the client and admins know the attribution is unverified.
        expect(await res.json()).toMatchObject({ accepted: 1, rejected: 0, unattested: 1 })
        expect(await attestationOf(ev.id)).toBe('mismatch')
        // The event is attributed to the proven session (jwt.sub), with the declared author kept.
        expect(await authoritativeOf(ev.id)).toBe(boundUser)
      })

      it('records authoritative_user_id = jwt.sub on every stored event, attested or mismatch', async () => {
        assertReady(token, 'token')
        const attested = uniqueEvent({ userId: boundUser })
        const foreign = uniqueEvent({ userId: '00000000-0000-4000-8000-0000000000fd' })
        expect(await (await postAudit([attested, foreign])).json()).toMatchObject({
          accepted: 2,
          rejected: 0,
          unattested: 1,
        })
        expect(await authoritativeOf(attested.id)).toBe(boundUser)
        expect(await attestationOf(attested.id)).toBe('attested')
        // The foreign event is stored (not undefined), labelled mismatch, attributed to the session.
        expect(await attestationOf(foreign.id)).toBe('mismatch')
        expect(await authoritativeOf(foreign.id)).toBe(boundUser)
      })

      /**
       * The shared-workstation scenario in full: user A did reads that were never flushed during
       * A's session (offline shift), then B logs in and the sync engine pushes the whole backlog
       * under B's person JWT. A's records MUST reach the central journal — labelled, not lost.
       */
      it('keeps a previous user’s backlog when flushed under the next person’s session', async () => {
        assertReady(token, 'token')
        const userA = '00000000-0000-4000-8000-0000000000a1'
        const userB = boundUser // the person JWT subject currently logged in
        const aRead1 = uniqueEvent({ userId: userA })
        const aRead2 = uniqueEvent({ userId: userA })
        const bRead = uniqueEvent({ userId: userB })
        const res = await postAudit([aRead1, aRead2, bRead])
        // Nothing lost: all three durably stored, none rejected; A's two are unattested.
        expect(await res.json()).toMatchObject({ accepted: 3, rejected: 0, unattested: 2 })
        expect(await attestationOf(aRead1.id)).toBe('mismatch')
        expect(await attestationOf(aRead2.id)).toBe('mismatch')
        expect(await attestationOf(bRead.id)).toBe('attested')
      })

      it('REFUSES the route without a person-session header', async () => {
        assertReady(token, 'token')
        const res = await createApp(pool).request('/api/v1/sync/audit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ events: [uniqueEvent({ userId: boundUser })] }),
        })
        expect(res.status).toBe(401)
        expect(await res.json()).toMatchObject({ code: 'auth.person_session_required' })
      })

      it('the admin read route surfaces attestation counts and recent entries (#54)', async () => {
        assertReady(token, 'token')
        // One attested and one mismatch, BOTH through the real push path: a
        // foreign-authored event is stored as `mismatch`, so the admin surface is fed by the live
        // journal rather than a hand-seeded row.
        await postAudit([
          uniqueEvent({ userId: boundUser }),
          uniqueEvent({ userId: '00000000-0000-4000-8000-0000000000aa' }),
        ])
        const summary = await listFacilityAccessAudit(
          pool,
          { siteId, deviceId, userId: boundUser, sessionId: 'test-session' },
          { limit: 200 },
        )
        expect(summary.counts.attested).toBeGreaterThanOrEqual(1)
        expect(summary.counts.mismatch).toBeGreaterThanOrEqual(1)
        expect(summary.recent.length).toBeGreaterThan(0)
        expect(summary.recent.some((e) => e.attested === 'mismatch')).toBe(true)
        expect(JSON.stringify(summary)).not.toContain('reason')
        // Consulting the journal is itself journalled.
        const viewed = await pool.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM access_audit
           WHERE site_id = $1 AND action = 'journal.view'`,
          [siteId],
        )
        expect(Number(viewed.rows[0]?.n ?? 0)).toBeGreaterThanOrEqual(1)
      })

      it('FAIL-CLOSED: an entry written without the column reads as unverified, never as attested', async () => {
        assertReady(token, 'token')
        const id = '00000000-0000-4000-8000-000000799999'
        await pool.query(
          `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
           VALUES ($1, $2, $3, $4, 'read', now())`,
          [id, siteId, deviceId, boundUser],
        )
        expect(await attestationOf(id)).toBe('unbound')
      })

      it('the database REFUSES an attestation value nobody defined', async () => {
        assertReady(token, 'token')
        await expect(
          pool.query(
            `INSERT INTO access_audit (id, site_id, device_id, user_id, user_id_attested, action, at)
             VALUES ($1, $2, $3, $4, 'totally-trustworthy', 'read', now())`,
            ['00000000-0000-4000-8000-000000799998', siteId, deviceId, boundUser],
          ),
        ).rejects.toThrow(/violates check constraint/)
      })
    })

    it('REFUSES a workstation with no signed-in user (role = null)', async () => {
      assertReady(token, 'token')
      // A workstation enrolled without a user session: the intended fail-closed state. It could
      // write to the central access journal, attributing reads to any userId it chose.
      await pool.query('UPDATE devices SET user_id = NULL WHERE id = $1', [deviceId])
      try {
        const res = await postAudit([auditEvent()])
        expect(res.status).toBe(403)
      } finally {
        await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2', [
          '00000000-0000-4000-8000-0000000000a0',
          deviceId,
        ])
      }
    })

    /**
     * A malformed event must be rejected DETERMINISTICALLY before the INSERT, so it can never abort
     * the batch transaction: a bad-UUID id that passed a presence check and threw at INSERT instead
     * would poison the transaction, rolling back every already-`accepted` row at COMMIT while the
     * route still answers 200 — silent holes in a regulatory journal.
     */
    it('a poison-pill event does not abort the batch — well-formed rows are durably stored', async () => {
      assertReady(token, 'token')
      const base = Date.now() % 1e9
      const mk = (n: number) => `00000000-0000-4000-8000-${String(base * 10 + n).padStart(12, '0')}`
      const good1 = auditEvent({ id: mk(1) })
      const badUuid = auditEvent({ id: 'not-a-uuid' })
      const badDate = auditEvent({ id: mk(2), at: 'not-a-date' })
      const good2 = auditEvent({ id: mk(3) })

      const res = await postAudit([good1, badUuid, badDate, good2])
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ accepted: 2, rejected: 2, failed: 0 })

      // The two well-formed rows are actually in the journal — proof the transaction was NOT poisoned.
      const stored = await pool.query<{ id: string }>(
        'SELECT id FROM access_audit WHERE id = ANY($1::uuid[])',
        [[good1.id, good2.id]],
      )
      expect(stored.rows.map((r) => r.id).sort()).toEqual([good1.id, good2.id].sort())
    })

    /**
     * The break-glass justification is free-text PHI, sealed under the DEK on the client and then
     * HYDRATED to cleartext before the push. It is encrypted at rest with the same per-site key as
     * every other clinical field.
     */
    it('stores the break-glass reason ENCRYPTED at rest, never in cleartext (M-6)', async () => {
      assertReady(token, 'token')
      const id = `00000000-0000-4000-8000-${String((Date.now() % 1e9) * 10 + 7).padStart(12, '0')}`
      const res = await postAudit([
        auditEvent({ id, action: 'break-glass', reason: 'emergency — patient unconscious' }),
      ])
      expect(res.status).toBe(200)
      const row = await pool.query<{ reason: string | null }>(
        'SELECT reason FROM access_audit WHERE id = $1',
        [id],
      )
      expect(row.rows[0].reason).not.toBeNull()
      expect(row.rows[0].reason).not.toContain('unconscious') // opaque envelope, not the free text
      // `v1.k<n>` — format version AND key generation, so a rotation can find this row later
      // without knowing when it was written.
      expect(row.rows[0].reason).toMatch(/^v1\.k1:/)
    })

    /**
     * A first-time break-glass insert emits `break_glass.opened` with ids/times only —
     * never the justification. A re-send of the same audit id must not emit again.
     */
    it('emits break_glass.opened once, without the justification', async () => {
      assertReady(token, 'token')
      const id = `00000000-0000-4000-8000-${String((Date.now() % 1e9) * 10 + 8).padStart(12, '0')}`
      const targetId = '00000000-0000-4000-8000-0000000000b1'
      const actorUserId = '00000000-0000-4000-8000-0000000000a0'
      const reason = 'emergency — patient unconscious'
      const first = await postAudit([
        auditEvent({ id, action: 'break-glass', reason, targetId, userId: actorUserId }),
      ])
      expect(first.status).toBe(200)
      expect(await first.json()).toMatchObject({ accepted: 1 })

      const events = await pool.query<{ kind: string; payload: Record<string, string> }>(
        `SELECT kind, payload FROM facility_outbound_events
          WHERE site_id = $1 AND kind = 'break_glass.opened'
            AND payload->>'auditId' = $2`,
        [siteId, id],
      )
      expect(events.rows).toHaveLength(1)
      expect(events.rows[0].payload).toEqual({
        auditId: id,
        actorUserId,
        declaredUserId: actorUserId,
        attestation: 'attested',
        targetId,
        at: expect.any(String),
      })
      expect(JSON.stringify(events.rows[0].payload)).not.toContain('unconscious')

      const again = await postAudit([
        auditEvent({ id, action: 'break-glass', reason, targetId, userId: actorUserId }),
      ])
      expect(again.status).toBe(200)
      const afterRetry = await pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM facility_outbound_events
          WHERE site_id = $1 AND kind = 'break_glass.opened'
            AND payload->>'auditId' = $2`,
        [siteId, id],
      )
      expect(afterRetry.rows[0].n).toBe('1')
    })

    /**
     * The receiver acts on the person the event names. An event the workstation attributes to a
     * colleague the server did not see (`mismatch`) must name the person the server PROVED present
     * as the actor, and carry the claim only as `declaredUserId` — reporting the claim as the actor
     * would point the review at someone who may never have touched the record.
     */
    it('names the proven person as the break-glass actor, never the declared one', async () => {
      assertReady(token, 'token')
      const id = `00000000-0000-4000-8000-${String((Date.now() % 1e9) * 10 + 9).padStart(12, '0')}`
      const declared = '00000000-0000-4000-8000-0000000000e7'
      const res = await postAudit([
        auditEvent({ id, action: 'break-glass', reason: 'forged attribution', userId: declared }),
      ])
      expect(await res.json()).toMatchObject({ accepted: 1, unattested: 1 })

      const events = await pool.query<{ payload: Record<string, string> }>(
        `SELECT payload FROM facility_outbound_events
          WHERE site_id = $1 AND kind = 'break_glass.opened' AND payload->>'auditId' = $2`,
        [siteId, id],
      )
      expect(events.rows).toHaveLength(1)
      const payload = events.rows[0].payload
      // The person session's subject — the fixture's signed-in user — is the actor.
      expect(payload.actorUserId).toBe('00000000-0000-4000-8000-0000000000a0')
      expect(payload.declaredUserId).toBe(declared)
      expect(payload.attestation).toBe('mismatch')
      expect(JSON.stringify(payload)).not.toContain('forged attribution')
    })
  })
})
