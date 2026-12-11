/**
 * An Art. 17 erasure is written to the erasure ledger, the file a restore replays: a
 * subject erased after the last backup would otherwise come back with the restored database.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { openTestPool, seedSignedInSite, TEST_MAIN_USER } from '../sync/testHelpers.js'
import { eraseFacilityPatientSubject } from './service.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

it('writes the erasure of a patient to the erasure ledger a restore replays', async () => {
  const facility = await seedSignedInSite(pool)
  const patientId = randomUUID()
  const sealed = encryptPayload(requirePayloadKeyring(), facility.siteId, {
    id: patientId,
    kind: 'Patient',
    bloodGroup: 'O',
  })
  await pool.query(
    `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
     VALUES ($1, $2, 'Patient', $3, 1, '000000000000001:00001:led', $4)`,
    [patientId, facility.siteId, JSON.stringify(sealed), patientId],
  )
  const ledger = join(mkdtempSync(join(tmpdir(), 'kenelafia-ledger-')), 'ledger.jsonl')
  vi.stubEnv('ERASURE_LEDGER_PATH', ledger)

  await eraseFacilityPatientSubject(pool, facility.siteId, patientId, {
    userId: TEST_MAIN_USER,
    deviceId: facility.deviceId,
  })

  const entries = readFileSync(ledger, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  expect(entries).toEqual([
    expect.objectContaining({ v: 1, siteId: facility.siteId, subjectId: patientId }),
  ])
})
