import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { withTenant } from '../db/db.js'
import { encryptPayload, decryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { purgeExpiredTombstones } from '../sites/entityPurge.js'
import { requireIdentityKeyring } from '../config.js'
import { loadPatientIdentities, upsertPatientIdentity } from '../crypto/identityVault.js'
import { bootSyncApiFixture } from './testHelpers.js'

describe('sync API (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
  })

  afterAll(async () => {
    await pool?.end()
  })

  /**
   * RGPD Art. 17 / Art. 5-1-e: a deleted entity's full payload — modified fields the server can read
   * plus the sealed nominative fields — must not persist forever. The retention sweep strips that
   * PHI down to the delete bookkeeping, without moving the row's sync position.
   */
  describe('tombstone PHI purge', () => {
    const KEYRING = singleKeyring('test-payload-secret-min32-characters!!')
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

    const insertTombstone = async (
      id: string,
      deletedAt: string,
      name: string,
      extra: Record<string, unknown> = {},
    ) => {
      const payload = encryptPayload(KEYRING, siteId, {
        id,
        del: 1,
        deletedAt,
        deleteReason: 'doublon',
        version: 3,
        updatedAtHlc: '0000000100:0000:dev',
        family: name, // a modified field the server can read
        enc: { iv: 'aaa', ct: 'bbb' }, // the sealed nominative fields
        fieldMeta: { family: { hlc: '000000000000100:00000:dev', deviceId: 'dev' } },
        ...extra,
      })
      await pool.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at)
         VALUES ($1, $2, 'Patient', $3, 3, '0000000100:0000:dev', $4)
         ON CONFLICT (site_id, entity_type, id)
           DO UPDATE SET payload = EXCLUDED.payload, deleted_at = EXCLUDED.deleted_at, purged_at = NULL`,
        [id, siteId, JSON.stringify(payload), deletedAt],
      )
    }
    const readRow = async (id: string) =>
      (
        await pool.query<{
          payload: Record<string, unknown>
          purged_at: Date | null
          updated_at_hlc: string
          version: number
        }>(
          'SELECT payload, purged_at, updated_at_hlc, version FROM entities WHERE site_id = $1 AND id = $2',
          [siteId, id],
        )
      ).rows[0]

    it('strips PHI past retention, keeps delete markers and the sync position, idempotently', async () => {
      const id = '00000000-0000-4000-8000-00000000e001'
      const deletedAt = daysAgo(40)
      await insertTombstone(id, deletedAt, 'Konaté-SECRET-NAME')
      const before = await readRow(id)

      const n = await withTenant(pool, siteId, (client) =>
        purgeExpiredTombstones(client, siteId, new Date(), 30),
      )
      expect(n.purged).toBeGreaterThanOrEqual(1)

      const after = await readRow(id)
      expect(after.purged_at).not.toBeNull()
      // Sync position untouched → invisible to replication, never re-pulled.
      expect(after.updated_at_hlc).toBe(before.updated_at_hlc)
      expect(after.version).toBe(before.version)
      // PHI gone, delete markers kept.
      const clear = decryptPayload(KEYRING, siteId, after.payload)
      expect(clear.family).toBeUndefined()
      expect(clear.enc).toBeUndefined()
      expect(clear.fieldMeta).toBeUndefined()
      expect(clear.del).toBe(1)
      expect(clear.deletedAt).toBe(deletedAt)
      // Belt-and-braces: the name never appears in the raw stored envelope in any form.
      expect(JSON.stringify(after.payload)).not.toContain('SECRET-NAME')

      // Idempotent: a second sweep does not re-process an already-purged row.
      const purgedAt = after.purged_at
      await withTenant(pool, siteId, (client) => purgeExpiredTombstones(client, siteId, new Date(), 30))
      expect((await readRow(id)).purged_at?.getTime()).toBe(purgedAt?.getTime())
    })

    it('orders every workstation to purge the tombstone it strips', async () => {
      const id = randomUUID()
      await insertTombstone(id, daysAgo(40), 'Ordered-SECRET')

      await withTenant(pool, siteId, (client) => purgeExpiredTombstones(client, siteId, new Date(), 30))

      const { rows } = await pool.query(
        'SELECT entity_type FROM entity_purges WHERE site_id = $1 AND entity_id = $2',
        [siteId, id],
      )
      expect(rows).toEqual([{ entity_type: 'Patient' }])
    })

    it("removes a stripped patient's name and contacts from the identity vault", async () => {
      const id = randomUUID()
      const ring = requireIdentityKeyring()
      await withTenant(pool, siteId, (client) =>
        upsertPatientIdentity(client, siteId, id, { family: 'Vaulted-SECRET' }, ring),
      )
      await insertTombstone(id, daysAgo(40), 'Vaulted-SECRET')

      await withTenant(pool, siteId, (client) => purgeExpiredTombstones(client, siteId, new Date(), 30))

      const left = await withTenant(pool, siteId, (client) =>
        loadPatientIdentities(client, siteId, [id], ring),
      )
      expect(left.size).toBe(0)
    })

    describe('a duplicate merged into another record', () => {
      const sweep = (pageSize?: number) =>
        withTenant(pool, siteId, (client) =>
          purgeExpiredTombstones(client, siteId, new Date(), 30, pageSize),
        )
      const ordered = async (ids: string[]) =>
        (
          await pool.query<{ entity_id: string }>(
            'SELECT entity_id FROM entity_purges WHERE site_id = $1 AND entity_id = ANY($2::uuid[])',
            [siteId, ids],
          )
        ).rows.map((r) => r.entity_id)
      const insertLivingPatient = async (id: string) => {
        await insertTombstone(id, daysAgo(40), 'Survivor', { del: 0, deletedAt: undefined })
        await pool.query('UPDATE entities SET deleted_at = NULL WHERE site_id = $1 AND id = $2', [
          siteId,
          id,
        ])
      }

      it('is kept, and no workstation is told to drop it, while the record that absorbed it lives', async () => {
        const [survivor, middle, first] = [randomUUID(), randomUUID(), randomUUID()]
        await insertLivingPatient(survivor)
        await insertTombstone(middle, daysAgo(40), 'Middle', { mergedInto: survivor })
        await insertTombstone(first, daysAgo(400), 'First', { mergedInto: middle })

        await sweep()

        for (const id of [middle, first]) expect((await readRow(id)).purged_at).toBeNull()
        expect(await ordered([middle, first])).toEqual([])
      })

      it('goes once the record that absorbed it has gone, down the whole chain', async () => {
        const [survivor, middle, first] = [randomUUID(), randomUUID(), randomUUID()]
        await insertTombstone(survivor, daysAgo(40), 'Survivor-SECRET')
        await insertTombstone(middle, daysAgo(50), 'Middle-SECRET', { mergedInto: survivor })
        await insertTombstone(first, daysAgo(60), 'First-SECRET', { mergedInto: middle })

        // One link at a time at worst, whatever order the ids fall in.
        for (let i = 0; i < 3; i++) await sweep()

        for (const id of [survivor, middle, first]) {
          const row = await readRow(id)
          expect(row.purged_at).not.toBeNull()
          expect(decryptPayload(KEYRING, siteId, row.payload).family).toBeUndefined()
        }
        expect((await ordered([survivor, middle, first])).sort()).toEqual(
          [survivor, middle, first].sort(),
        )
      })

      it('does not hold up the sweep of the records that follow it', async () => {
        const survivor = randomUUID()
        await insertLivingPatient(survivor)
        const keptIds = ['00000000-0000-4000-8000-00000000a001', '00000000-0000-4000-8000-00000000a002']
        for (const id of keptIds)
          await insertTombstone(id, daysAgo(40), 'Kept', { mergedInto: survivor })
        // Sorts after both: a sweep that read one page of two would never reach it.
        const deleted = 'ffffffff-ffff-4fff-8fff-fffffffff001'
        await insertTombstone(deleted, daysAgo(40), 'Deleted-SECRET')

        await sweep(2)

        expect((await readRow(deleted)).purged_at).not.toBeNull()
        for (const id of keptIds) expect((await readRow(id)).purged_at).toBeNull()
      })

      it('is swept like any other when its pointer names no record', async () => {
        const id = randomUUID()
        await insertTombstone(id, daysAgo(40), 'Broken-SECRET', { mergedInto: 'not-a-uuid' })
        await sweep()
        expect((await readRow(id)).purged_at).not.toBeNull()
      })
    })

    it('leaves a tombstone still within retention untouched', async () => {
      const id = '00000000-0000-4000-8000-00000000e002'
      await insertTombstone(id, daysAgo(2), 'Recent-SECRET')
      await withTenant(pool, siteId, (client) => purgeExpiredTombstones(client, siteId, new Date(), 30))
      const after = await readRow(id)
      expect(after.purged_at).toBeNull()
      expect(decryptPayload(KEYRING, siteId, after.payload).family).toBe('Recent-SECRET')
    })

    /**
     * One unreadable tombstone must not freeze the whole site's retention: inside `withTenant`, a
     * throw would roll back every readable strip in the same batch, and the un-`ORDER BY`'d `LIMIT`
     * page would re-serve the same poison on every sweep. So the readable strips commit, the poison
     * is counted, and nothing throws here.
     */
    it('commits readable strips even when a tombstone is unreadable — no rollback, no freeze (#338)', async () => {
      const goodId = '00000000-0000-4000-8000-00000000e0a1'
      const poisonId = '00000000-0000-4000-8000-00000000e0a2'
      try {
        await insertTombstone(goodId, daysAgo(40), 'Readable-SECRET')
        // A poison row: its payload is not a decryptable envelope (a retired key generation or a
        // tampered ciphertext produces exactly this). `decryptPayload` throws on it.
        await pool.query(
          `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at)
           VALUES ($1, $2, 'Patient', $3, 1, '0000000100:0000:dev', $4)
           ON CONFLICT (site_id, entity_type, id)
             DO UPDATE SET payload = EXCLUDED.payload, deleted_at = EXCLUDED.deleted_at, purged_at = NULL`,
          [poisonId, siteId, JSON.stringify({ notAnEnvelope: true }), daysAgo(40)],
        )

        const result = await withTenant(pool, siteId, (client) =>
          purgeExpiredTombstones(client, siteId, new Date(), 30),
        )
        // Counted, never swallowed, and it did NOT throw (a throw rolls back the good strip too).
        expect(result.unreadable).toBe(1)
        expect(result.purged).toBeGreaterThanOrEqual(1)

        // The decisive assertion: the readable strip COMMITTED despite the poison in the same batch.
        const good = await readRow(goodId)
        expect(good.purged_at).not.toBeNull()
        expect(JSON.stringify(good.payload)).not.toContain('Readable-SECRET')
        // The poison stays unpurged (it still holds PHI, correctly surfaced) but froze nothing.
        expect((await readRow(poisonId)).purged_at).toBeNull()
      } finally {
        // The poison is an UNDECRYPTABLE row on the shared site; leaving it would 500 every later
        // test that pulls this site. Remove it (and the good row) whatever the outcome.
        await pool.query('DELETE FROM entities WHERE site_id = $1 AND id = ANY($2::uuid[])', [
          siteId,
          [goodId, poisonId],
        ])
      }
    })
  })
})
