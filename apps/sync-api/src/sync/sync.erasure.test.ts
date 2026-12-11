import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { encryptPayload, decryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { erasePatientSubject } from '../sites/entityPurge.js'
import { eraseFacilityPatientSubject } from '../facility/service.js'
import {
  purgeAttachmentObjectsForSite,
  ATTACHMENT_PURGE_CONCURRENCY,
} from '../storage/attachmentPurge.js'
import { assertReady } from '../test/support.js'
import {
  attachmentObjectPrefix,
  attachmentVerifiedKey,
  type PushChangesRequest,
} from '@kenelafia/api-contract'
import { syncAuthHeaders, bootSyncApiFixture, TEST_AUTHOR } from './testHelpers.js'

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

  describe('on-demand subject erasure', () => {
    const KEYRING = singleKeyring('test-payload-secret-min32-characters!!')
    const patientId = '00000000-0000-4000-8000-00000000e100'
    const encounterId = '00000000-0000-4000-8000-00000000e101'

    const insertLive = async (
      id: string,
      entityType: string,
      clear: Record<string, unknown>,
      subjectId: string | null,
    ) => {
      const payload = encryptPayload(KEYRING, siteId, clear)
      await pool.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
         VALUES ($1, $2, $3, $4, 1, '0000000200:0000:dev', $5)
         ON CONFLICT (site_id, entity_type, id)
           DO UPDATE SET payload = EXCLUDED.payload, purged_at = NULL, deleted_at = NULL,
                         subject_id = EXCLUDED.subject_id`,
        [id, siteId, entityType, JSON.stringify(payload), subjectId],
      )
    }

    it('strips Patient + linked entities immediately', async () => {
      await insertLive(
        patientId,
        'Patient',
        {
          id: patientId,
          del: 0,
          version: 1,
          updatedAtHlc: '0000000200:0000:dev',
          family: 'Erasure-SECRET',
          enc: { iv: 'aaa', ct: 'bbb' },
        },
        patientId,
      )
      await insertLive(
        encounterId,
        'Encounter',
        {
          id: encounterId,
          patientId,
          del: 0,
          version: 1,
          updatedAtHlc: '0000000200:0000:dev',
          periodStart: '2026-01-01',
        },
        patientId,
      )

      const n = await withTenant(pool, siteId, (client) =>
        erasePatientSubject(client, siteId, patientId, new Date()),
      )
      expect(n.purgedEntities).toBe(2)

      for (const id of [patientId, encounterId]) {
        const row = (
          await pool.query<{
            payload: Record<string, unknown>
            purged_at: Date | null
            deleted_at: Date | null
          }>('SELECT payload, purged_at, deleted_at FROM entities WHERE site_id = $1 AND id = $2', [
            siteId,
            id,
          ])
        ).rows[0]
        expect(row.purged_at).not.toBeNull()
        expect(row.deleted_at).not.toBeNull()
        const clear = decryptPayload(KEYRING, siteId, row.payload)
        expect(clear.family).toBeUndefined()
        expect(clear.periodStart).toBeUndefined()
        expect(clear.enc).toBeUndefined()
        expect(clear.del).toBe(1)
        expect(JSON.stringify(row.payload)).not.toContain('Erasure-SECRET')
      }
    })

    /**
     * The object store being unreachable must NOT read as a completed erasure. In this suite the
     * store is deliberately unconfigured (beforeAll deletes S3_* and resets the client), so
     * `objectStorageEnabled()` is false — the exact production case where the store is down or
     * refused encryption at boot. The attachment DELETE loop is then skipped, so `ok` must flip to
     * false rather than leave the X-ray bytes on disk unreported.
     */
    it('reports ok:false and counts unreachable attachments when the object store is down (#336)', async () => {
      const erasePatientId = '00000000-0000-4000-8000-00000000e360'
      const attachmentId = '00000000-0000-4000-8000-00000000e361'
      await insertLive(
        erasePatientId,
        'Patient',
        {
          id: erasePatientId,
          del: 0,
          version: 1,
          updatedAtHlc: '0000000200:0000:dev',
          family: 'Store-Down',
        },
        erasePatientId,
      )
      await insertLive(
        attachmentId,
        'Attachment',
        {
          id: attachmentId,
          patientId: erasePatientId,
          del: 0,
          version: 1,
          updatedAtHlc: '0000000200:0000:dev',
        },
        erasePatientId,
      )

      const res = await eraseFacilityPatientSubject(pool, siteId, erasePatientId, {
        userId: '00000000-0000-4000-8000-0000000000a0',
        deviceId,
      })

      // The bytes were never even reached, so the erasure is incomplete — not a silent success.
      expect(res.attachmentObjectsUnreachable).toBe(1)
      expect(res.attachmentObjectsPurged).toBe(0)
      expect(res.attachmentObjectsFailed).toBe(0) // distinct from unreachable: we did not try
      expect(res.ok).toBe(false)
      // The DB rows are still tombstoned (fail-closed on the store must not skip the metadata purge).
      expect(res.purgedEntities).toBeGreaterThanOrEqual(2)
    })

    /**
     * The erasure must count EVERY attachment, not a slice: the bounded fan-out must still reach the
     * whole set. The store is down in this suite, so all N are `unreachable` — a loop that stopped
     * early would report fewer, and `ok` would flip to true on the missing ones.
     */
    it('counts every attachment as unreachable when the store is down — the whole set (#304)', async () => {
      const subject = randomUUID()
      await insertLive(
        subject,
        'Patient',
        { id: subject, del: 0, version: 1, updatedAtHlc: '0000000200:0000:dev', family: 'Multi-Attach' },
        subject,
      )
      const N = 5
      for (let i = 0; i < N; i++) {
        const attachmentId = randomUUID()
        await insertLive(
          attachmentId,
          'Attachment',
          {
            id: attachmentId,
            patientId: subject,
            del: 0,
            version: 1,
            updatedAtHlc: '0000000200:0000:dev',
          },
          subject,
        )
      }

      const res = await eraseFacilityPatientSubject(pool, siteId, subject, {
        userId: '00000000-0000-4000-8000-0000000000a0',
        deviceId,
      })

      expect(res.attachmentObjectsUnreachable).toBe(N)
      expect(res.attachmentObjectsPurged).toBe(0)
      expect(res.attachmentObjectsFailed).toBe(0)
      expect(res.ok).toBe(false)
      expect(res.purgedEntities).toBeGreaterThanOrEqual(N + 1) // patient + N attachments
    })

    /**
     * The shared bounded purge + batch delete, driven directly with a FAKE object deleter so the
     * purged/failed accounting and the single batch `attachment_id = ANY(...)` delete are proven
     * against the real database without a live object store (this suite has none). Deps are injected;
     * production passes the real store-enabled check and `deleteAttachmentObjectsUnder`.
     */
    describe('purgeAttachmentObjectsForSite — bounded concurrency + batch delete (#304)', () => {
      const seedObjects = async (n: number): Promise<string[]> => {
        const ids: string[] = []
        for (let i = 0; i < n; i++) {
          const attachmentId = randomUUID()
          await pool.query(
            `INSERT INTO attachment_objects
               (site_id, attachment_id, object_key, sha256, size_bytes, content_type, status, uploaded_at)
             VALUES ($1, $2, $3, 'deadbeef', 3, 'application/octet-stream', 'ready', now())`,
            [siteId, attachmentId, attachmentVerifiedKey(siteId, attachmentId, 'deadbeef')],
          )
          ids.push(attachmentId)
        }
        return ids
      }
      const remainingRows = async (ids: string[]): Promise<Set<string>> => {
        const { rows } = await pool.query<{ attachment_id: string }>(
          'SELECT attachment_id FROM attachment_objects WHERE site_id = $1 AND attachment_id = ANY($2::uuid[])',
          [siteId, ids],
        )
        return new Set(rows.map((r) => r.attachment_id))
      }

      it('deletes every object and drops every row when the store accepts all', async () => {
        const ids = await seedObjects(5)
        const counts = await purgeAttachmentObjectsForSite(pool, siteId, ids, {
          storeEnabled: () => true,
          deleteAttachmentObjects: () => Promise.resolve({ ok: true as const }),
        })
        expect(counts).toEqual({ purged: 5, failed: 0, unreachable: 0 })
        expect(await remainingRows(ids)).toEqual(new Set()) // the batch delete removed all rows
      })

      it('drops ONLY the survivors and counts the refused object as failed', async () => {
        const ids = await seedObjects(5)
        const refusedId = ids[2]
        const refusedPrefix = attachmentObjectPrefix(siteId, refusedId)
        const counts = await purgeAttachmentObjectsForSite(pool, siteId, ids, {
          storeEnabled: () => true,
          // The store refuses exactly one object; its bytes survive, so its row must survive too.
          // A typed reason, so the purge's log can say WHY it is incomplete.
          deleteAttachmentObjects: (prefix) =>
            Promise.resolve(
              prefix === refusedPrefix
                ? { ok: false as const, reason: 'forbidden' as const }
                : { ok: true as const },
            ),
        })
        expect(counts).toEqual({ purged: 4, failed: 1, unreachable: 0 })
        // Batch delete removed the four survivors and KEPT the refused one as a retry marker.
        expect(await remainingRows(ids)).toEqual(new Set([refusedId]))
      })

      it('reaches every object past the concurrency bound (completeness of the fan-out)', async () => {
        const n = ATTACHMENT_PURGE_CONCURRENCY * 3 + 1 // more than one window of the bounded pool
        const ids = await seedObjects(n)
        const attempted = new Set<string>()
        const counts = await purgeAttachmentObjectsForSite(pool, siteId, ids, {
          storeEnabled: () => true,
          deleteAttachmentObjects: (prefix) => {
            attempted.add(prefix)
            return Promise.resolve({ ok: true as const })
          },
        })
        expect(counts.purged).toBe(n)
        expect(attempted.size).toBe(n) // every object attempted exactly once
        expect(await remainingRows(ids)).toEqual(new Set())
      })

      it('reports unreachable and deletes nothing when the store is unusable', async () => {
        const ids = await seedObjects(4)
        // Real deps: this suite runs with the object store unconfigured, so storeEnabled() is false.
        const counts = await purgeAttachmentObjectsForSite(pool, siteId, ids)
        expect(counts).toEqual({ purged: 0, failed: 0, unreachable: 4 })
        expect(await remainingRows(ids)).toEqual(new Set(ids)) // nothing deleted — bytes untouched
      })
    })

    /**
     * The offline-first case, which is the NORMAL one here: a workstation offline during the
     * erasure pushes, on return, an edit made before it. The upsert must refuse it: if it were
     * accepted, `purged_at` would stay set and the retention sweep could never revisit the
     * resurrected row.
     */
    it('refuses a push that would resurrect an erased subject', async () => {
      assertReady(token, 'token')
      const app = createApp(pool)
      const erasedId = '00000000-0000-4000-8000-00000000e300'
      await insertLive(
        erasedId,
        'Patient',
        { id: erasedId, del: 0, version: 1, updatedAtHlc: '0000000400:0000:dev', family: 'Gone' },
        erasedId,
      )
      await withTenant(pool, siteId, (client) =>
        erasePatientSubject(client, siteId, erasedId, new Date()),
      )

      const push: PushChangesRequest = {
        siteId,
        deviceId,
        changes: [
          {
            changeId: '00000000-0000-4000-8000-00000000e301',
            entityType: 'Patient',
            entityId: erasedId,
            category: 'demographic',
            op: 'update',
            version: 2,
            baseVersion: 1,
            hlc: '000000000000900:00001:dev-a',
            deviceId,
            siteId,
            authorId: TEST_AUTHOR,
            wallClock: '2026-07-22T12:00:00Z',
            changedFields: ['family'],
            patch: {
              id: erasedId,
              version: 2,
              updatedAtHlc: '000000000000900:00001:dev-a',
              family: 'Resurrected-SECRET',
            },
          },
        ],
      }
      const res = await app.request('/api/v1/sync/push', {
        method: 'POST',
        headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(push),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        acked: string[]
        results: { outcome: string; reason?: string }[]
      }
      expect(body.results[0].outcome).toBe('review')
      expect(body.results[0].reason).toBe('subject_erased')
      // Terminal, and NOT acked: the client keeps it visible instead of believing it landed.
      expect(body.acked).toHaveLength(0)

      const after = (
        await pool.query<{ payload: Record<string, unknown>; purged_at: Date | null }>(
          'SELECT payload, purged_at FROM entities WHERE site_id = $1 AND id = $2',
          [siteId, erasedId],
        )
      ).rows[0]
      expect(after.purged_at).not.toBeNull()
      expect(JSON.stringify(after.payload)).not.toContain('Resurrected-SECRET')
    })

    it('refuses a NEW-id record for an already-erased subject (Art. 17 durability, #audit)', async () => {
      assertReady(token, 'token')
      const app = createApp(pool)
      const forgottenId = '00000000-0000-4000-8000-00000000e320'
      await insertLive(
        forgottenId,
        'Patient',
        {
          id: forgottenId,
          del: 0,
          version: 1,
          updatedAtHlc: '0000000401:0000:dev',
          family: 'Forgotten',
        },
        forgottenId,
      )
      await withTenant(pool, siteId, (client) =>
        erasePatientSubject(client, siteId, forgottenId, new Date()),
      )
      // Register the pushing author (a known User) so the author gate PASSES — otherwise it would
      // incidentally park the push and mask whether the SUBJECT guard is what prevents resurrection.
      // With the guard disabled, this same push then reaches applyChange and stores the PHI.
      await insertLive(
        TEST_AUTHOR,
        'User',
        { id: TEST_AUTHOR, del: 0, version: 1, updatedAtHlc: '0000000200:0000:dev' },
        null,
      )

      // A workstation offline during the erasure pushes a BRAND-NEW observation (a fresh id the
      // server never saw) referencing the forgotten patient — the same-id guard cannot catch it.
      const newObsId = '00000000-0000-4000-8000-00000000e321'
      const push: PushChangesRequest = {
        siteId,
        deviceId,
        changes: [
          {
            changeId: '00000000-0000-4000-8000-00000000e322',
            entityType: 'Observation',
            entityId: newObsId,
            category: 'clinical',
            op: 'create',
            version: 1,
            baseVersion: null,
            hlc: '000000000000901:00001:dev-a',
            deviceId,
            siteId,
            authorId: TEST_AUTHOR,
            wallClock: '2026-07-22T12:00:00Z',
            changedFields: ['patientId'],
            patch: {
              id: newObsId,
              kind: 'Observation',
              version: 1,
              updatedAtHlc: '000000000000901:00001:dev-a',
              del: 0,
              patientId: forgottenId,
            },
          },
        ],
      }
      const res = await app.request('/api/v1/sync/push', {
        method: 'POST',
        headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(push),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        acked: string[]
        results: { outcome: string; reason?: string }[]
      }
      // Parked as subject_erased (not applied), and NOT acked — the forgotten patient stays forgotten.
      expect(body.results[0].outcome).toBe('review')
      expect(body.results[0].reason).toBe('subject_erased')
      expect(body.acked).toHaveLength(0)
      // And nothing was stored under the new id.
      const stored = await pool.query('SELECT id FROM entities WHERE site_id = $1 AND id = $2', [
        siteId,
        newObsId,
      ])
      expect(stored.rows).toHaveLength(0)
    })

    /**
     * The erasure has to REACH the workstations. Stripping the server row is not enough: the entity
     * pull is a strictly increasing cursor over `updated_at_hlc`, which a purge deliberately does not
     * move, so a purged record never travels again and every other workstation keeps its decryptable
     * copy in IndexedDB forever.
     */
    it('publishes every erased entity on the purge feed, with a monotonic cursor', async () => {
      assertReady(token, 'token')
      const app = createApp(pool)
      const subject = '00000000-0000-4000-8000-00000000e400'
      const linked = '00000000-0000-4000-8000-00000000e401'

      await insertLive(
        subject,
        'Patient',
        { id: subject, del: 0, version: 1, updatedAtHlc: '0000000500:0000:dev', family: 'Feed' },
        subject,
      )
      await insertLive(
        linked,
        'Encounter',
        { id: linked, patientId: subject, del: 0, version: 1, updatedAtHlc: '0000000500:0000:dev' },
        subject,
      )

      const before = await app.request('/api/v1/sync/purges', {
        headers: { Authorization: `Bearer ${token}` },
      })
      const beforeBody = (await before.json()) as { purges: { seq: number; entityId: string }[] }
      const cursor = beforeBody.purges.reduce((max, p) => Math.max(max, p.seq), 0)

      await withTenant(pool, siteId, (client) =>
        erasePatientSubject(client, siteId, subject, new Date()),
      )

      const res = await app.request(`/api/v1/sync/purges?since=${cursor}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        purges: { seq: number; entityType: string; entityId: string }[]
      }
      const ids = body.purges.map((p) => p.entityId)
      expect(ids).toContain(subject)
      expect(ids).toContain(linked)
      // Strictly increasing, so the client cursor can never rewind or skip.
      const seqs = body.purges.map((p) => p.seq)
      expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)

      // Replayed from the same cursor, the feed is idempotent — the entries stay, they do not double.
      const again = await app.request(`/api/v1/sync/purges?since=${cursor}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const againBody = (await again.json()) as { purges: { entityId: string }[] }
      expect(againBody.purges.filter((p) => p.entityId === subject)).toHaveLength(1)

      // And nothing new is queued past the end of the feed.
      const tail = await app.request(`/api/v1/sync/purges?since=${Math.max(...seqs)}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      expect(((await tail.json()) as { purges: unknown[] }).purges).toHaveLength(0)
    })

    it('refuses a malformed cursor instead of replaying the whole feed', async () => {
      assertReady(token, 'token')
      const app = createApp(pool)
      for (const since of ['abc', '-1', '1.5']) {
        const res = await app.request(`/api/v1/sync/purges?since=${since}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        expect(res.status).toBe(400)
      }
    })

    /**
     * A restore to a pre-erase PITR point resurrects PHI, because `entity_purges` lives inside
     * pgdata. Simulate that rewind (re-insert full PHI + clear purged_at), then re-apply the
     * ledger and prove the subject is stripped again.
     */
    it('re-applying the erasure ledger strips a subject resurrected by a simulated restore', async () => {
      const { mkdtempSync, rmSync } = await import('node:fs')
      const { tmpdir } = await import('node:os')
      const { join } = await import('node:path')
      const { appendErasureLedgerEntry, reapplyErasureLedger, reapplyErasureLedgerExitCode } =
        await import('../sites/erasureLedger.js')

      const dir = mkdtempSync(join(tmpdir(), 'erasure-restore-'))
      const ledgerPath = join(dir, 'ledger.jsonl')
      const subject = randomUUID()
      const encounterId = randomUUID()

      try {
        await insertLive(
          subject,
          'Patient',
          {
            id: subject,
            del: 0,
            version: 1,
            updatedAtHlc: '0000000600:0000:dev',
            family: 'RestoreResurrect',
          },
          subject,
        )
        await insertLive(
          encounterId,
          'Encounter',
          {
            id: encounterId,
            patientId: subject,
            del: 0,
            version: 1,
            updatedAtHlc: '0000000600:0000:dev',
            note: 'clinical note that must not survive',
          },
          subject,
        )

        const erased = await eraseFacilityPatientSubject(pool, siteId, subject, {
          userId: '00000000-0000-4000-8000-0000000000a0',
          deviceId,
        })
        expect(erased.purgedEntities).toBeGreaterThanOrEqual(2)

        // Record what a successful erase would have appended (facility path also appends when
        // ERASURE_LEDGER_PATH is set; here we pin the path explicitly for the oracle).
        appendErasureLedgerEntry(
          {
            v: 1,
            siteId,
            subjectId: subject,
            erasedAt: new Date().toISOString(),
            attachmentIds: [],
          },
          ledgerPath,
        )

        // Simulate a restore that rewound past the erase: cleartext PHI is back, purged_at is null.
        await insertLive(
          subject,
          'Patient',
          {
            id: subject,
            del: 0,
            version: 1,
            updatedAtHlc: '0000000600:0000:dev',
            family: 'RestoreResurrect',
          },
          subject,
        )
        await insertLive(
          encounterId,
          'Encounter',
          {
            id: encounterId,
            patientId: subject,
            del: 0,
            version: 1,
            updatedAtHlc: '0000000600:0000:dev',
            note: 'clinical note that must not survive',
          },
          subject,
        )
        await withTenant(pool, siteId, (client) =>
          client.query(
            `UPDATE entities SET purged_at = NULL, deleted_at = NULL
             WHERE site_id = $1 AND id = ANY($2::uuid[])`,
            [siteId, [subject, encounterId]],
          ),
        )

        const before = await withTenant(pool, siteId, async (client) => {
          const { rows } = await client.query<{ payload: Record<string, unknown> }>(
            `SELECT payload FROM entities WHERE site_id = $1 AND id = $2`,
            [siteId, encounterId],
          )
          return decryptPayload(KEYRING, siteId, rows[0].payload)
        })
        expect(before.note).toBe('clinical note that must not survive')
        expect(before.purgedAt).toBeUndefined()

        const result = await reapplyErasureLedger(pool, ledgerPath)
        expect(reapplyErasureLedgerExitCode(result)).toBe(0)
        expect(result.subjects).toBe(1)
        expect(result.purgedEntities).toBeGreaterThanOrEqual(2)

        const after = await withTenant(pool, siteId, async (client) => {
          const { rows } = await client.query<{
            purged_at: Date | null
            payload: Record<string, unknown>
          }>(`SELECT purged_at, payload FROM entities WHERE site_id = $1 AND id = $2`, [
            siteId,
            encounterId,
          ])
          return {
            purgedAt: rows[0].purged_at,
            clear: decryptPayload(KEYRING, siteId, rows[0].payload),
          }
        })
        expect(after.purgedAt).not.toBeNull()
        expect(after.clear.note).toBeUndefined()
        expect(after.clear.purgedAt).toBeTruthy()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})
