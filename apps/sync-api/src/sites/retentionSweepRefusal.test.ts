/**
 * The refusal, driven through the REGISTERED JOB rather than the pure rule.
 *
 * `retentionAuthorization.test.ts` proves the decision. This proves the WIRING — that
 * `tombstone-phi-purge` actually consults it, and that a tombstone long past its window still holds
 * its PHI afterwards. Those are different claims, and only the second one is what a patient's record
 * depends on. Same reasoning: a rule nobody calls protects nothing.
 *
 * Both tests run against the SAME seeded row, and the pair is the point:
 *
 *   - unconfigured  → the PHI must still be there  (the guard works)
 *   - configured    → the PHI must be gone         (the guard is not simply breaking the sweep)
 *
 * Without the second, "the data survived" is satisfied just as well by a sweep that no longer works
 * at all — which would be a worse bug wearing this test's green.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createPool, runMigrations, withTenant, databaseUrl } from '../db/db.js'
import { decryptPayload, encryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { BACKGROUND_JOBS } from '../jobs/backgroundJobDefinitions.js'
import { requireDatabase } from '../test/support.js'
import { RETENTION_LEGAL_BASIS_VAR } from './retentionAuthorization.js'

const SITE = 'retention-refusal-test'
const SECRET = 'retention-test-payload-secret-min32chars!!'
const KEYRING = singleKeyring(SECRET)
const PHI = 'PHI-THAT-MUST-SURVIVE-AN-UNRATIFIED-WINDOW'

const tombstoneJob = BACKGROUND_JOBS.find((j) => j.name === 'tombstone-phi-purge')

describe('tombstone-phi-purge refuses an unratified retention window', () => {
  let pool: pg.Pool
  let entityId: string
  const saved = new Map<string, string | undefined>()

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
    process.env.SYNC_PAYLOAD_SECRET = SECRET
    pool = createPool()
    // Fail-closed harness: an integration suite without its database must be RED, never a fast green.
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'retention-test', 'RTT')
       ON CONFLICT (id) DO NOTHING`,
      [SITE],
    )
  })

  afterAll(async () => {
    // Entities only. The application role holds no DELETE grant on `sites` —
    // the row is the audit anchor that must outlive the tenant's data, so the fixture leaves it and
    // the `ON CONFLICT DO NOTHING` insert above makes re-runs idempotent.
    await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])
    await pool.end()
  })

  beforeEach(async () => {
    for (const name of ['TOMBSTONE_RETENTION_DAYS', RETENTION_LEGAL_BASIS_VAR]) {
      saved.set(name, process.env[name])
      delete process.env[name]
    }
    await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])

    // A tombstone deleted 400 days ago — past ANY plausible window, so if it survives it is because
    // the sweep declined, not because the row was too young.
    entityId = randomUUID()
    const deletedAt = new Date(Date.now() - 400 * 86_400_000).toISOString()
    const sealed = encryptPayload(KEYRING, SITE, {
      id: entityId,
      kind: 'Patient',
      del: 1,
      deletedAt,
      family: PHI,
    })
    await pool.query(
      `INSERT INTO entities (site_id, entity_type, id, payload, version, updated_at_hlc, deleted_at)
       VALUES ($1, 'Patient', $2, $3, 1, $4, $5)`,
      [SITE, entityId, JSON.stringify(sealed), `hlc-${entityId}`, deletedAt],
    )
  })

  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  /**
   * The stored row DECRYPTED — the only oracle that can answer "is the PHI still there?".
   *
   * Reading `JSON.stringify(row.payload)` looks like it works and proves nothing: the column is
   * encrypted at rest (`_serverEnc`), so the plaintext is never in it either way. An assertion
   * written as `not.toContain(PHI)` against that string passes on a row that still holds every
   * field — a vacuous green.
   */
  async function storedFamily(): Promise<unknown> {
    const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM entities WHERE site_id = $1 AND id = $2',
      [SITE, entityId],
    )
    if (!rows[0]) return null
    return decryptPayload(KEYRING, SITE, rows[0].payload).family
  }

  async function runSweep(): Promise<number> {
    if (!tombstoneJob) throw new Error('tombstone-phi-purge is not registered')
    return tombstoneJob.run(pool, new Date())
  }

  it('leaves the PHI in place when neither the window nor its basis is configured', async () => {
    expect(await runSweep()).toBe(0)
    expect(await storedFamily()).toBe(PHI)
  })

  it('still refuses when the window is set but no legal basis names its source', async () => {
    process.env.TOMBSTONE_RETENTION_DAYS = '30'
    expect(await runSweep()).toBe(0)
    expect(await storedFamily()).toBe(PHI)
  })

  it('still refuses when the basis is a placeholder pasted in to silence it', async () => {
    process.env.TOMBSTONE_RETENTION_DAYS = '30'
    process.env[RETENTION_LEGAL_BASIS_VAR] = 'TODO (legal)'
    expect(await runSweep()).toBe(0)
    expect(await storedFamily()).toBe(PHI)
  })

  it('POSITIVE CONTROL: purges once the window AND its legal basis are both stated', async () => {
    // Without this the three refusals above would also pass against a sweep that is simply broken.
    process.env.TOMBSTONE_RETENTION_DAYS = '30'
    process.env[RETENTION_LEGAL_BASIS_VAR] = 'Art. L1111-7 CSP, 20 years — counsel memo 2026-08-08'
    expect(await runSweep()).toBe(1)
    expect(await storedFamily()).not.toBe(PHI)
  })

  it('Art. 17 is untouched: the sweep declining does not disable per-subject erasure', async () => {
    // The refusal is scoped to the TIMER. A data subject's explicit erasure request is a lawful
    // instruction, not a guess, and blocking it would trade one compliance failure for a worse one.
    // `purged_at` is what that path sets, and nothing here consults the retention window to do it.
    await withTenant(pool, SITE, (client) =>
      client.query(
        `UPDATE entities SET payload = $3, purged_at = now() WHERE site_id = $1 AND id = $2`,
        [
          SITE,
          entityId,
          JSON.stringify(encryptPayload(KEYRING, SITE, { id: entityId, kind: 'Patient', del: 1 })),
        ],
      ),
    )
    expect(await storedFamily()).not.toBe(PHI)
  })
})
