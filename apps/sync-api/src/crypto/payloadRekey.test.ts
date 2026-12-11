/**
 * Key rotation end to end, against a real PostgreSQL.
 *
 * The unit tests in `payloadCrypto.test.ts` prove the envelope carries a generation. What they
 * cannot prove is the part an operator actually depends on during an incident: that a service
 * holding two generations reads BOTH out of the database, that the walk converts every row rather
 * than an arbitrary page of them, and that the new UPDATE privilege on `access_audit` is as narrow
 * as the schema's grant and policy claim. Each of those needs the database.
 *
 * Requires PostgreSQL (`requireDatabase`) — a suite finishing in a few milliseconds here means the
 * database was absent and nothing ran.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import {
  SERVER_ENC_MARKER,
  type PayloadKeyring,
  type ServerEncEnvelope,
  decryptField,
  decryptPayload,
  encryptField,
  encryptPayload,
  singleKeyring,
} from './payloadCrypto.js'
import { REKEY_BATCH, rekeySite } from './payloadRekey.js'
import { signWebhookPayload } from '../integrations/signature.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

const SECRET_G1 = 'rekey-generation-one-secret-min32chars!!'
const SECRET_G2 = 'rekey-generation-two-secret-min32chars!!'

/** Before the rotation: one secret, generation 1, exactly what a deployment starts with. */
const KEYRING_G1: PayloadKeyring = singleKeyring(SECRET_G1)

/** After the rotation: writes generation 2, still reads generation 1. */
const KEYRING_G2: PayloadKeyring = {
  current: { generation: 2, secret: SECRET_G2 },
  previous: new Map([[1, SECRET_G1]]),
}

/** After the old secret is retired: generation 2 only. Anything still on 1 becomes unreadable. */
const KEYRING_G2_ONLY: PayloadKeyring = {
  current: { generation: 2, secret: SECRET_G2 },
  previous: new Map(),
}

const SITE = `rekey-site-${randomUUID()}`

function envelopeOf(stored: Record<string, unknown>): ServerEncEnvelope {
  return stored[SERVER_ENC_MARKER] as ServerEncEnvelope
}

describe('payload key rotation (PostgreSQL integration)', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'rekey-test', 'RKY')
       ON CONFLICT (id) DO NOTHING`,
      [SITE],
    )
  })

  afterAll(async () => {
    await pool.query('DELETE FROM access_audit WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM sync_review WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM sites WHERE id = $1', [SITE])
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query('DELETE FROM access_audit WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM sync_review WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])
  })

  /** Insert an entity sealed under `keyring`, bypassing the sync routes. */
  async function seedEntity(keyring: PayloadKeyring, clear: Record<string, unknown>): Promise<string> {
    const id = randomUUID()
    const sealed = encryptPayload(keyring, SITE, { ...clear, id })
    await pool.query(
      `INSERT INTO entities (site_id, entity_type, id, payload, version, updated_at_hlc)
       VALUES ($1, 'Patient', $2, $3, 1, $4)`,
      [SITE, id, JSON.stringify(sealed), `hlc-${id}`],
    )
    return id
  }

  async function readEntity(id: string): Promise<Record<string, unknown>> {
    const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM entities WHERE site_id = $1 AND id = $2',
      [SITE, id],
    )
    return rows[0].payload
  }

  async function seedAuditReason(keyring: PayloadKeyring, reason: string): Promise<string> {
    const id = randomUUID()
    await pool.query(
      `INSERT INTO access_audit (id, site_id, device_id, user_id, action, reason, at)
       VALUES ($1, $2, $3, $4, 'view-record', $5, now())`,
      [id, SITE, randomUUID(), randomUUID(), encryptField(keyring, SITE, reason)],
    )
    return id
  }

  async function readAuditReason(id: string): Promise<string | null> {
    const { rows } = await pool.query<{ reason: string | null }>(
      'SELECT reason FROM access_audit WHERE id = $1',
      [id],
    )
    return rows[0].reason
  }

  it('reads a value sealed under the previous generation and one under the current, side by side', async () => {
    const old = await seedEntity(KEYRING_G1, { family: 'Traoré' })
    const fresh = await seedEntity(KEYRING_G2, { family: 'Diallo' })

    // One service, one keyring, two generations in the same table.
    expect(decryptPayload(KEYRING_G2, SITE, await readEntity(old)).family).toBe('Traoré')
    expect(decryptPayload(KEYRING_G2, SITE, await readEntity(fresh)).family).toBe('Diallo')
    expect(envelopeOf(await readEntity(old)).k).toBe(1)
    expect(envelopeOf(await readEntity(fresh)).k).toBe(2)
  })

  it('refuses, by name, a generation whose secret the keyring no longer holds', async () => {
    const old = await seedEntity(KEYRING_G1, { family: 'Sissoko' })
    // The operator retired the old secret too early. This must be a loud, specific refusal — not a
    // generic decryption error the walk would misread as tampering.
    await expect(readEntity(old).then((p) => decryptPayload(KEYRING_G2_ONLY, SITE, p))).rejects.toThrow(
      /generation 1/,
    )
  })

  it('converts every row of a site, past the batch size, and reports the count', async () => {
    // MORE rows than one page: a walk that stops at the first LIMIT would report success having
    // converted an arbitrary slice — the failure, in a new place.
    const total = REKEY_BATCH + 37
    const ids: string[] = []
    for (let i = 0; i < total; i++) ids.push(await seedEntity(KEYRING_G1, { seq: i }))

    const report = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
    expect(report.converted).toBe(total)
    expect(report.unreadable).toBe(0)

    const { rows } = await pool.query<{ stale: string }>(
      `SELECT count(*) AS stale FROM entities
       WHERE site_id = $1 AND COALESCE((payload->'_serverEnc'->>'k')::int, 1) <> 2`,
      [SITE],
    )
    expect(Number(rows[0].stale)).toBe(0)

    // The point of the whole exercise: after the walk the OLD secret is no longer needed.
    for (const id of [ids[0], ids[REKEY_BATCH], ids[total - 1]]) {
      expect(decryptPayload(KEYRING_G2_ONLY, SITE, await readEntity(id)).seq).toBeTypeOf('number')
    }
  })

  it('is idempotent — a second run converts nothing and changes no plaintext', async () => {
    const id = await seedEntity(KEYRING_G1, { family: 'Coulibaly' })
    const first = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
    expect(first.converted).toBe(1)

    const afterFirst = await readEntity(id)
    const second = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
    expect(second.converted).toBe(0)
    expect(second.alreadyCurrent).toBe(1)
    // Untouched byte for byte: an idempotent walk that rewrote the row anyway would churn the
    // table and defeat the SQL filter on every later run.
    expect(await readEntity(id)).toEqual(afterFirst)
    expect(decryptPayload(KEYRING_G2, SITE, afterFirst).family).toBe('Coulibaly')
  })

  it('counts an unreadable row instead of reporting a clean rotation', async () => {
    await seedEntity(KEYRING_G1, { family: 'Keïta' })
    // A row sealed with a secret nobody holds — a restored backup from a forgotten generation.
    await seedEntity(singleKeyring('a-secret-that-is-in-no-keyring-abc!!'), { family: 'Lost' })

    const report = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
    expect(report.converted).toBe(1)
    expect(report.unreadable).toBe(1)
  })

  it('re-encrypts an access-audit reason and keeps its plaintext', async () => {
    const id = await seedAuditReason(KEYRING_G1, 'patient collapsed, no consent obtainable')
    expect(await readAuditReason(id)).toMatch(/^v1\.k1:/)

    const report = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
    expect(report.converted).toBe(1)

    const rotated = await readAuditReason(id)
    expect(rotated).toMatch(/^v1\.k2:/)
    expect(decryptField(KEYRING_G2_ONLY, SITE, rotated)).toBe('patient collapsed, no consent obtainable')
  })

  it('re-encrypts a webhook secret, which still signs once the old generation is retired', async () => {
    // The HMAC secret of a webhook is sealed with the same field envelope. Left out of
    // the walk, retiring generation 1 would stop every delivery of every facility at once.
    const webhookId = randomUUID()
    const secret = 'whsec_rotation-test-secret'
    await pool.query(
      `INSERT INTO facility_webhooks (site_id, webhook_id, url, secret_enc, events)
       VALUES ($1, $2, 'https://hooks.example.org/x', $3, ARRAY['booking.created'])`,
      [SITE, webhookId, encryptField(KEYRING_G1, SITE, secret)],
    )
    try {
      const report = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
      expect(report.converted).toBe(1)
      expect(report.unreadable).toBe(0)

      const { rows } = await pool.query<{ secret_enc: string }>(
        'SELECT secret_enc FROM facility_webhooks WHERE site_id = $1 AND webhook_id = $2',
        [SITE, webhookId],
      )
      expect(rows[0].secret_enc).toMatch(/^v1\.k2:/)
      const reopened = decryptField(KEYRING_G2_ONLY, SITE, rows[0].secret_enc)
      expect(reopened).toBe(secret)
      // Same secret, same signature: the receiver notices nothing.
      expect(signWebhookPayload(reopened!, 1791187200, '{}')).toBe(
        signWebhookPayload(secret, 1791187200, '{}'),
      )

      const again = await withTenant(pool, SITE, (c) => rekeySite(c, KEYRING_G2, SITE))
      expect(again.converted).toBe(0)
    } finally {
      await pool.query('DELETE FROM facility_webhooks WHERE site_id = $1', [SITE])
    }
  })

  describe('the schema grants re-encryption and nothing else', () => {
    /**
     * Proven by attempting each forbidden write as the tenant role and requiring a refusal. A
     * migration comment claiming "column-scoped" is worth nothing until the database says no —
     * `.hadolint.yaml` once carried a rule name that silently checked nothing for exactly this
     * reason.
     */
    it('refuses to rewrite who, what or when', async () => {
      const id = await seedAuditReason(KEYRING_G1, 'a justification')
      for (const [column, value] of [
        ['action', 'something-else'],
        ['user_id', randomUUID()],
        ['device_id', randomUUID()],
      ] as const) {
        await expect(
          withTenant(pool, SITE, (c) =>
            c.query(`UPDATE access_audit SET ${column} = $1 WHERE id = $2`, [value, id]),
          ),
        ).rejects.toThrow(/permission denied/i)
      }
    })

    it('refuses to blank an existing justification', async () => {
      const id = await seedAuditReason(KEYRING_G1, 'a justification')
      await expect(
        withTenant(pool, SITE, (c) =>
          c.query('UPDATE access_audit SET reason = NULL WHERE id = $1', [id]),
        ),
      ).rejects.toThrow(/policy/i)
    })

    it('refuses to invent a justification on an access that never carried one', async () => {
      const id = randomUUID()
      await pool.query(
        `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
         VALUES ($1, $2, $3, $4, 'view-record', now())`,
        [id, SITE, randomUUID(), randomUUID()],
      )
      const forged = await withTenant(pool, SITE, (c) =>
        c.query('UPDATE access_audit SET reason = $1 WHERE id = $2', ['forged', id]),
      )
      // The RESTRICTIVE `USING` makes the row invisible to UPDATE: no error, no row touched.
      expect(forged.rowCount).toBe(0)
      expect(await readAuditReason(id)).toBeNull()
    })
  })
})
