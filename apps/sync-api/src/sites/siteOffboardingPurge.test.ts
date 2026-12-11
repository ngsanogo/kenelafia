/**
 * Offboarding purge against a real PostgreSQL + RustFS.
 *
 * The claim under test is a data-protection one: a facility offboarded past its retention window has
 * its patients' records and imaging bytes REMOVED from the shared database, while the audit anchor
 * (the `sites` row + the `site.purge` journal entry) and the access journal survive. None of that
 * can be shown without a database and an object store — an in-memory double would only prove the
 * code calls itself.
 *
 * Requires PostgreSQL (`requireDatabase`) and RustFS (`requireObjectStorage`): a suite that finishes
 * in a few milliseconds here means a dependency was absent and nothing ran.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { attachmentUploadKey, attachmentVerifiedKey } from '@kenelafia/api-contract'
import '@kenelafia/config/env/load'
import { createPool, databaseUrl, runMigrations } from '../db/db.js'
import { requireDatabase, requireObjectStorage } from '../test/support.js'
import { deleteSite } from '../platform/service.js'
import {
  SiteOffboardingIncompleteError,
  listPurgeableSites,
  purgeOffboardedSite,
  sweepOffboardedSites,
} from './siteOffboardingPurge.js'
import { classifyS3Error, ensureBucketReady, getS3Client, resetS3ClientForTests } from '../storage/s3.js'
import { markObjectStorageUnusable, resetObjectStorageStateForTests } from '../storage/config.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const PREFIX = 'offboard-purge-test-'
const DAY_MS = 24 * 60 * 60 * 1000

const S3_ENDPOINT = process.env.S3_ENDPOINT?.trim() ?? 'http://localhost:9000'
const S3_BUCKET = process.env.S3_BUCKET?.trim() ?? 'kenelafia'

/** Insert a site row directly (superuser bypasses RLS), returning its fresh id. */
async function seedSite(pool: pg.Pool): Promise<string> {
  const id = `${PREFIX}${randomUUID()}`
  await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'offboard-test', 'OFF')`, [id])
  return id
}

/** Seed `count` live patient entities for a site. Payload content is irrelevant — the purge deletes
 * by `site_id` and never decrypts — so a plain marker is enough. Returns the ids. */
async function seedEntities(pool: pg.Pool, siteId: string, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const id = randomUUID()
    ids.push(id)
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, 'Patient', $3, 1, $4)`,
      [id, siteId, JSON.stringify({ marker: 'PHI-THAT-MUST-GO' }), `hlc-${id}`],
    )
  }
  return ids
}

/** Seed one access-audit row for the site (a "someone read this chart" entry). */
async function seedAccessAudit(pool: pg.Pool, siteId: string, patientId: string): Promise<void> {
  await pool.query(
    `INSERT INTO access_audit
       (id, site_id, device_id, user_id, user_id_attested, authoritative_user_id,
        action, target_type, target_id, emergency, reason, at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'attested', $3, 'read', 'Patient', $4, false, NULL, now())`,
    [siteId, randomUUID(), randomUUID(), patientId],
  )
}

/** Seed an attachment_objects metadata row for the site (no bytes unless `putBytes`). */
async function seedAttachment(
  pool: pg.Pool,
  siteId: string,
  opts: { putBytes?: boolean } = {},
): Promise<{ attachmentId: string; objectKey: string }> {
  const attachmentId = randomUUID()
  // Where a completed upload lives: the server-written, digest-named key.
  const objectKey = attachmentVerifiedKey(siteId, attachmentId, 'deadbeef')
  await pool.query(
    `INSERT INTO attachment_objects
       (site_id, attachment_id, object_key, sha256, size_bytes, content_type, status, uploaded_at)
     VALUES ($1, $2, $3, 'deadbeef', 3, 'application/octet-stream', 'ready', now())`,
    [siteId, attachmentId, objectKey],
  )
  if (opts.putBytes) {
    await getS3Client()!.send(
      new PutObjectCommand({ Bucket: S3_BUCKET, Key: objectKey, Body: new Uint8Array([1, 2, 3]) }),
    )
  }
  return { attachmentId, objectKey }
}

/** True when the store holds `key`; a real 404 is `false`, anything else fails the test loudly. */
async function objectExists(key: string): Promise<boolean> {
  try {
    await getS3Client()!.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: key }))
    return true
  } catch (err) {
    if (classifyS3Error(err) === 'not_found') return false
    throw err
  }
}

async function countEntities(pool: pg.Pool, siteId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM entities WHERE site_id = $1',
    [siteId],
  )
  return Number(rows[0].n)
}

async function countAttachmentRows(pool: pg.Pool, siteId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM attachment_objects WHERE site_id = $1',
    [siteId],
  )
  return Number(rows[0].n)
}

async function readSite(
  pool: pg.Pool,
  siteId: string,
): Promise<{ status: string; offboarded_at: Date | null; purged_at: Date | null } | undefined> {
  const { rows } = await pool.query<{
    status: string
    offboarded_at: Date | null
    purged_at: Date | null
  }>('SELECT status, offboarded_at, purged_at FROM sites WHERE id = $1', [siteId])
  return rows[0]
}

describe('offboarding purge (PostgreSQL + RustFS integration)', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.S3_ENDPOINT = S3_ENDPOINT
    process.env.S3_BUCKET = S3_BUCKET
    process.env.S3_ACCESS_KEY = process.env.S3_ACCESS_KEY?.trim() ?? 'kenelafia-dev'
    process.env.S3_SECRET_KEY = process.env.S3_SECRET_KEY?.trim() ?? 'kenelafia-dev-secret-min16'
    process.env.S3_REGION = process.env.S3_REGION ?? 'us-east-1'
    process.env.S3_FORCE_PATH_STYLE = 'true'
    delete process.env.S3_OPTIONAL
    resetS3ClientForTests()
    resetObjectStorageStateForTests()

    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await requireObjectStorage(S3_ENDPOINT)
    await runMigrations(pool)
    await ensureBucketReady()
  })

  afterAll(async () => {
    resetObjectStorageStateForTests()
    await pool.query(`DELETE FROM platform_audit_log WHERE site_id LIKE $1`, [`${PREFIX}%`])
    await pool.end()
  })

  it('removes every entity + attachment bytes, keeps the sites row, access journal and audits it', async () => {
    const site = await seedSite(pool)
    const patientIds = await seedEntities(pool, site, 5)
    await seedAccessAudit(pool, site, patientIds[0])
    const { objectKey } = await seedAttachment(pool, site, { putBytes: true })
    await deleteSite(pool, site)

    // Precondition: the bytes really are in the store, so a later absence proves erasure, not that
    // there was never anything there.
    expect(await objectExists(objectKey), 'attachment bytes should exist before purge').toBe(true)

    const result = await purgeOffboardedSite(pool, site)

    expect(result.entities).toBe(5)
    expect(result.attachmentRows).toBe(1)
    expect(result.attachmentObjectsPurged).toBe(1)
    expect(result.attachmentObjectsFailed).toBe(0)
    expect(result.attachmentObjectsUnreachable).toBe(0)

    // PHI is gone: entity rows, attachment rows, and the object bytes.
    expect(await countEntities(pool, site)).toBe(0)
    expect(await countAttachmentRows(pool, site)).toBe(0)
    expect(await objectExists(objectKey), 'attachment bytes must be erased').toBe(false)

    // The audit anchor survives: the sites row (marked purged, still 'deleted'), the access journal,
    // and a single platform 'site.purge' entry.
    const row = await readSite(pool, site)
    expect(row?.status).toBe('deleted')
    expect(row?.purged_at, 'purged_at must be stamped once complete').not.toBeNull()

    const { rows: audit } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform_audit_log WHERE site_id = $1 AND action = 'site.purge'`,
      [site],
    )
    expect(Number(audit[0].n)).toBe(1)

    const { rows: journal } = await pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM access_audit WHERE site_id = $1',
      [site],
    )
    expect(Number(journal[0].n), 'the access journal is retained under its own 90-day floor').toBe(1)
  })

  /**
   * Offboarding erases the site's whole attachment PREFIX, not the keys its rows name. An
   * upload that was never completed — or one that landed after its registration was erased — has no
   * `attachment_objects` row at all, and is still this facility's patients' bytes. Oracle: erasing
   * only the row-named keys leaves the orphan below on disk.
   */
  it('also erases attachment bytes no row names (an orphan upload)', async () => {
    const site = await seedSite(pool)
    const { objectKey } = await seedAttachment(pool, site, { putBytes: true })
    const orphan = attachmentUploadKey(site, randomUUID())
    await getS3Client()!.send(
      new PutObjectCommand({ Bucket: S3_BUCKET, Key: orphan, Body: new Uint8Array([4, 5, 6]) }),
    )
    await deleteSite(pool, site)
    expect(await objectExists(orphan), 'the orphan must exist before purge').toBe(true)

    const result = await purgeOffboardedSite(pool, site)

    expect(result.attachmentObjectsPurged).toBe(2)
    expect(await objectExists(objectKey)).toBe(false)
    expect(await objectExists(orphan), 'an unregistered upload must not survive offboarding').toBe(false)
  })

  /**
   * The facility's warehouse copy is part of what offboarding destroys — its landing rows
   * and its analytic schema hold the same patients, pseudonymised. Oracle: before `ops_extract.forget_site`
   * the purge left both in place.
   */
  it('also removes the warehouse landing rows and the analytic schema', async () => {
    // A short id: an analytic schema name must fit PostgreSQL's identifiers (`ops_extract.omop_schema_name`).
    const site = `${PREFIX}${randomUUID().slice(0, 8)}`
    await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'offboard-test', 'OFF')`, [
      site,
    ])
    await pool.query(
      `INSERT INTO ops_extract.entities (site_id, entity_type, entity_id, person_key, payload)
       VALUES ($1, 'Patient', $2, 'PSN-OFFBOARDED', '{}')`,
      [site, randomUUID()],
    )
    const { rows } = await pool.query<{ s: string }>('SELECT ops_extract.omop_schema_name($1) AS s', [
      site,
    ])
    await pool.query(`CREATE SCHEMA "${rows[0].s}"`)
    await pool.query(`CREATE TABLE "${rows[0].s}".person (person_id int)`)
    await deleteSite(pool, site)

    await purgeOffboardedSite(pool, site)

    const landing = await pool.query('SELECT 1 FROM ops_extract.entities WHERE site_id = $1', [site])
    expect(landing.rowCount).toBe(0)
    const schema = await pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [rows[0].s])
    expect(schema.rowCount, 'the analytic schema must not survive offboarding').toBe(0)
  })

  it('fails closed when attachment bytes are unreachable: nothing deleted, not marked purged', async () => {
    const site = await seedSite(pool)
    await seedEntities(pool, site, 3)
    await seedAttachment(pool, site) // metadata row, no bytes
    await deleteSite(pool, site)

    // The object store is down / refused encryption at boot. The bytes cannot be confirmed gone, so
    // the purge must refuse rather than mark the facility erased with an X-ray still on disk.
    markObjectStorageUnusable()
    try {
      await expect(purgeOffboardedSite(pool, site)).rejects.toBeInstanceOf(
        SiteOffboardingIncompleteError,
      )
    } finally {
      resetObjectStorageStateForTests()
    }

    // Fail-CLOSED means fail-COMPLETE: the rows are still there and the site is NOT marked purged, so
    // the next sweep retries the whole thing.
    expect(await countEntities(pool, site)).toBe(3)
    expect(await countAttachmentRows(pool, site)).toBe(1)
    expect((await readSite(pool, site))?.purged_at).toBeNull()
  })

  it('offboarding stamps the window, and a site is purgeable only after it elapses', async () => {
    const site = await seedSite(pool)
    await deleteSite(pool, site)

    const row = await readSite(pool, site)
    expect(row?.status).toBe('deleted')
    expect(row?.offboarded_at, 'deleteSite must start the retention clock').not.toBeNull()
    const offboardedAt = row!.offboarded_at!.getTime()

    const oneDayLater = new Date(offboardedAt + 1 * DAY_MS)
    expect(
      await listPurgeableSites(pool, oneDayLater, 30),
      'a site one day into a 30-day window must not be purgeable',
    ).not.toContain(site)

    const pastWindow = new Date(offboardedAt + 31 * DAY_MS)
    expect(await listPurgeableSites(pool, pastWindow, 30)).toContain(site)
  })

  it('sweepOffboardedSites purges a site past its window and leaves one still inside it', async () => {
    const pastWindow = await seedSite(pool)
    await seedEntities(pool, pastWindow, 4)
    await deleteSite(pool, pastWindow)
    // Backdate the offboarding to 40 days ago — well past the 30-day window passed in below.
    await pool.query(`UPDATE sites SET offboarded_at = now() - interval '40 days' WHERE id = $1`, [
      pastWindow,
    ])

    const insideWindow = await seedSite(pool)
    await seedEntities(pool, insideWindow, 2)
    await deleteSite(pool, insideWindow) // offboarded_at = now → inside the window

    // The window is an explicit ARGUMENT with no default to inherit, so the test states the
    // number it is testing against instead of depending on one chosen elsewhere.
    await sweepOffboardedSites(pool, new Date(), 30)

    expect(await countEntities(pool, pastWindow), 'past-window site should be purged').toBe(0)
    expect((await readSite(pool, pastWindow))?.purged_at).not.toBeNull()

    expect(await countEntities(pool, insideWindow), 'in-window site must be untouched').toBe(2)
    expect((await readSite(pool, insideWindow))?.purged_at).toBeNull()
  })
})
