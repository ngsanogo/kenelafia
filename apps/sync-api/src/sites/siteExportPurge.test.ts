/**
 * Whole-facility export and on-demand purge against a real PostgreSQL + RustFS.
 *
 * Every test seeds the facilities it reads, each with sealed entities, identity-vault rows and an
 * attachment (registration + stored bytes). The claims under test:
 *   - the export of facility A holds A's entities, identity and attachment listing, and NOTHING of B;
 *   - the manifest's digests match the files, and a package that could not be completed says so;
 *   - the purge refuses an active facility, a wrong confirmation and a placeholder basis;
 *   - after the purge, the proof is clean for A (entities, identity, attachment rows, stored objects)
 *     while B is untouched and still exports in full.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { attachmentVerifiedKey } from '@kenelafia/api-contract'
import '@kenelafia/config/env/load'
import { withTenant } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { upsertPatientIdentity } from '../crypto/identityVault.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { requireObjectStorage } from '../test/support.js'
import { deleteSite } from '../platform/service.js'
import { openTestPool } from '../sync/testHelpers.js'
import { proveSitePurged, purgeSiteOnDemand } from './siteOffboardingPurge.js'
import { exportSitePackage, type SiteExportManifest } from './siteExport.js'
import { ensureBucketReady, getS3Client, resetS3ClientForTests } from '../storage/s3.js'
import { resetObjectStorageStateForTests } from '../storage/config.js'

/**
 * The dev stack's RustFS, as the root `.env` names it. Read when the file loads, because
 * `openTestPool` clears the object-store settings for the suites that run without a store.
 */
const S3 = {
  endpoint: process.env.S3_ENDPOINT?.trim() ?? 'http://localhost:9000',
  bucket: process.env.S3_BUCKET?.trim() ?? 'kenelafia',
  accessKey: process.env.S3_ACCESS_KEY?.trim() ?? 'kenelafia-dev',
  secretKey: process.env.S3_SECRET_KEY?.trim() ?? 'kenelafia-dev-secret-min16',
}
const LEGAL_BASIS = 'Counsel memo 2026-10-10, offboarding contract §4'
const PACKAGE_FILES = ['attachments.ndjson', 'entities.ndjson', 'identity.ndjson', 'keyvault.ndjson']

let pool: pg.Pool
const packageDirs: string[] = []

beforeAll(async () => {
  pool = await openTestPool()
  process.env.S3_ENDPOINT = S3.endpoint
  process.env.S3_BUCKET = S3.bucket
  process.env.S3_ACCESS_KEY = S3.accessKey
  process.env.S3_SECRET_KEY = S3.secretKey
  process.env.S3_REGION = process.env.S3_REGION ?? 'us-east-1'
  process.env.S3_FORCE_PATH_STYLE = 'true'
  delete process.env.S3_OPTIONAL
  resetS3ClientForTests()
  resetObjectStorageStateForTests()
  await requireObjectStorage(S3.endpoint)
  await ensureBucketReady()
})

afterAll(async () => {
  resetObjectStorageStateForTests()
  await pool.end()
  await Promise.all(packageDirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

interface SeededFacility {
  siteId: string
  patients: [string, string]
  familyMarker: string
  clinicalMarker: string
  objectKey: string
}

/** An attachment as the store holds it: sealed bytes, registered under their own digest. */
const SEALED_BYTES = new Uint8Array([1, 2, 3])
const SEALED_SHA256 = createHash('sha256').update(SEALED_BYTES).digest('hex')

async function putObject(key: string, body: Uint8Array): Promise<void> {
  await getS3Client()!.send(new PutObjectCommand({ Bucket: S3.bucket, Key: key, Body: body }))
}

/**
 * A facility of its own, as the push and upload paths leave one: two patients (a sealed clinical
 * stub and an identity-vault row each) and one attachment registered with its bytes in the store.
 * The markers are unique, so a package can be searched for another facility's data.
 */
async function seedFacility(label: string): Promise<SeededFacility> {
  const siteId = `site-export-${label}-${randomUUID().slice(0, 8)}`
  const familyMarker = `Family${label.toUpperCase()}${randomUUID().slice(0, 6)}`
  const clinicalMarker = `Clinical${label.toUpperCase()}${randomUUID().slice(0, 6)}`
  const patients: [string, string] = [randomUUID(), randomUUID()]
  await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'export-test', 'EXP')`, [
    siteId,
  ])
  await withTenant(pool, siteId, async (client) => {
    for (const id of patients) {
      const sealed = encryptPayload(requirePayloadKeyring(), siteId, {
        id,
        kind: 'Patient',
        allergiesSummary: clinicalMarker,
      })
      await client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
         VALUES ($1, $2, 'Patient', $3, 1, $4, $5)`,
        [id, siteId, JSON.stringify(sealed), `hlc-${id}`, id],
      )
      await upsertPatientIdentity(client, siteId, id, { family: familyMarker }, requireIdentityKeyring())
    }
  })
  const attachmentId = randomUUID()
  const objectKey = attachmentVerifiedKey(siteId, attachmentId, SEALED_SHA256)
  await withTenant(pool, siteId, (client) =>
    client.query(
      `INSERT INTO attachment_objects
         (site_id, attachment_id, object_key, sha256, size_bytes, content_type, status, uploaded_at)
       VALUES ($1, $2, $3, $4, 3, 'application/pdf', 'ready', now())`,
      [siteId, attachmentId, objectKey, SEALED_SHA256],
    ),
  )
  await putObject(objectKey, SEALED_BYTES)
  await withTenant(pool, siteId, (client) =>
    client.query(`INSERT INTO facility_key_vaults (site_id, vault, version) VALUES ($1, $2, 3)`, [
      siteId,
      JSON.stringify({ marker: `Vault${label.toUpperCase()}` }),
    ]),
  )
  return { siteId, patients, familyMarker, clinicalMarker, objectKey }
}

/** An empty directory of the test's own, removed when the file ends. */
async function newPackageDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kfa-export-'))
  packageDirs.push(dir)
  return dir
}

async function exportTo(
  facility: SeededFacility,
): Promise<{ pkg: string; manifest: SiteExportManifest }> {
  const pkg = join(await newPackageDir(), 'pkg')
  return { pkg, manifest: await exportSitePackage(pool, facility.siteId, pkg) }
}

/** The three data files of a package, as one text to search. */
async function packageText(pkg: string): Promise<string> {
  const files = await Promise.all(PACKAGE_FILES.map((name) => readFile(join(pkg, name), 'utf8')))
  return files.join('\n')
}

/** What a manifest should say of each data file: computed here from the bytes on disk. */
async function digestsOnDisk(
  pkg: string,
): Promise<Record<string, { sha256: string; bytes: number; lines: number }>> {
  const entries = await Promise.all(
    PACKAGE_FILES.map(async (name) => {
      const bytes = await readFile(join(pkg, name))
      const digest = {
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
        lines: bytes.toString('utf8').split('\n').length - 1,
      }
      return [name, digest] as const
    }),
  )
  return Object.fromEntries(entries)
}

/** The facility offboarded, then purged on an operator's instruction with a real legal basis. */
async function offboardAndPurge(facility: SeededFacility) {
  await deleteSite(pool, facility.siteId)
  return purgeSiteOnDemand(pool, facility.siteId, {
    confirmSiteId: facility.siteId,
    legalBasis: LEGAL_BASIS,
  })
}

describe('whole-facility export (PostgreSQL + RustFS integration)', () => {
  it('exports the entities, identity vault and object listing of one facility, decrypted, and nothing of another', async () => {
    const a = await seedFacility('a')
    const b = await seedFacility('b')

    const { pkg, manifest } = await exportTo(a)
    const files = (await readdir(pkg)).sort()
    const content = await packageText(pkg)

    expect(files).toEqual([
      'attachments.ndjson',
      'entities.ndjson',
      'identity.ndjson',
      'keyvault.ndjson',
      'manifest.json',
      'objects',
    ])
    expect(manifest.counts).toEqual({
      entities: 2,
      identities: 2,
      attachmentRows: 1,
      attachmentObjects: 1,
      attachmentBytes: 3,
    })
    expect(manifest.complete).toBe(true)
    expect(manifest.attachmentListing).toBe('ok')
    // A's data is there, decrypted.
    expect(content).toContain(a.familyMarker)
    expect(content).toContain(a.clinicalMarker)
    expect(content).toContain(a.patients[0])
    expect(content).toContain(a.patients[1])
    // B's data is not — not its markers, not its ids, not its object keys.
    expect(content).not.toContain(b.familyMarker)
    expect(content).not.toContain(b.clinicalMarker)
    expect(content).not.toContain(b.patients[0])
    expect(content).not.toContain(b.patients[1])
    expect(content).not.toContain(b.siteId)
  })

  it('keeps the identity half out of the clinical entities file', async () => {
    const a = await seedFacility('a')

    const { pkg } = await exportTo(a)
    const entities = await readFile(join(pkg, 'entities.ndjson'), 'utf8')

    expect(entities).toContain(a.clinicalMarker)
    expect(entities).not.toContain(a.familyMarker)
  })

  it('writes a manifest whose digests are those of the files, and names the facility', async () => {
    const a = await seedFacility('a')

    const { pkg, manifest } = await exportTo(a)
    const onDisk = JSON.parse(await readFile(join(pkg, 'manifest.json'), 'utf8')) as unknown
    const digests = await digestsOnDisk(pkg)

    expect(manifest.files).toEqual(digests)
    expect(manifest.siteId).toBe(a.siteId)
    expect(onDisk).toEqual(manifest)
  })

  it('journals each export in the platform audit log', async () => {
    const a = await seedFacility('a')

    await exportTo(a)
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform_audit_log WHERE site_id = $1 AND action = 'site.export'`,
      [a.siteId],
    )

    expect(Number(rows[0]?.n)).toBe(1)
  })

  it('refuses to export an unknown facility', async () => {
    const dir = await newPackageDir()

    const exported = exportSitePackage(pool, 'site-export-missing', join(dir, 'pkg'))

    await expect(exported).rejects.toThrow(/site not found/)
  })

  it('refuses to export into a non-empty directory', async () => {
    const b = await seedFacility('b')
    const { pkg } = await exportTo(b)

    const again = exportSitePackage(pool, b.siteId, pkg)

    await expect(again).rejects.toThrow(/non-empty/)
  })

  it('copies each stored object as stored, under the digest it was registered with', async () => {
    const a = await seedFacility('a')

    const { pkg, manifest } = await exportTo(a)
    const lines = (await readFile(join(pkg, 'attachments.ndjson'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const object = lines.find((line) => line.kind === 'object')

    expect(object).toEqual({
      kind: 'object',
      key: a.objectKey,
      sizeBytes: 3,
      copied: true,
      file: 'objects/000001',
      sha256: SEALED_SHA256,
      matchesRegistration: true,
    })
    expect(new Uint8Array(await readFile(join(pkg, 'objects/000001')))).toEqual(SEALED_BYTES)
    expect(manifest.unreadable.objects).toBe(0)
    expect(manifest.complete).toBe(true)
  })

  it('carries the facility key vault as stored, so a member can open the copied objects', async () => {
    const a = await seedFacility('a')

    const { pkg } = await exportTo(a)
    const vault = (await readFile(join(pkg, 'keyvault.ndjson'), 'utf8')).trim()

    expect(JSON.parse(vault)).toEqual({ version: 3, vault: { marker: 'VaultA' } })
  })

  it('reports a package incomplete when an object no longer matches its registered digest', async () => {
    const tampered = await seedFacility('d')
    await putObject(tampered.objectKey, new Uint8Array([9, 9, 9]))

    const { pkg, manifest } = await exportTo(tampered)
    const attachments = await readFile(join(pkg, 'attachments.ndjson'), 'utf8')

    expect(attachments).toContain('"matchesRegistration":false')
    expect(manifest.unreadable.objects).toBe(1)
    expect(manifest.complete).toBe(false)
  })

  it('reports a package incomplete when a stored row cannot be decrypted', async () => {
    const poisoned = await seedFacility('c')
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, 'Encounter', $3, 1, 'hlc-bad')`,
      [randomUUID(), poisoned.siteId, JSON.stringify({ _serverEnc: 'garbage' })],
    )

    const { manifest } = await exportTo(poisoned)

    expect(manifest.unreadable.entities).toBe(1)
    expect(manifest.counts.entities).toBe(2)
    expect(manifest.complete).toBe(false)
  })
})

describe('on-demand facility purge (PostgreSQL + RustFS integration)', () => {
  it.each([
    {
      refusal: 'confirmation_mismatch',
      when: 'the confirmation names another facility',
      confirm: () => 'other',
      legalBasis: LEGAL_BASIS,
    },
    {
      refusal: 'legal_basis_missing',
      when: 'the legal basis is a placeholder',
      confirm: (siteId: string) => siteId,
      legalBasis: 'TODO (legal)',
    },
    {
      refusal: 'site.not_offboarded',
      when: 'the facility is still active',
      confirm: (siteId: string) => siteId,
      legalBasis: LEGAL_BASIS,
    },
  ])('refuses to purge when $when, and removes nothing', async ({ refusal, confirm, legalBasis }) => {
    const a = await seedFacility('a')

    const outcome = await purgeSiteOnDemand(pool, a.siteId, {
      confirmSiteId: confirm(a.siteId),
      legalBasis,
    })
    const proof = await proveSitePurged(pool, a.siteId)

    expect(outcome).toEqual({ ok: false, refusal })
    expect(proof).toEqual({
      entities: 2,
      identityRows: 2,
      attachmentRows: 1,
      verificationRows: 0,
      attachmentObjects: 1,
      clean: false,
    })
  })

  it('refuses to purge an unknown facility', async () => {
    const outcome = await purgeSiteOnDemand(pool, 'site-export-ghost', {
      confirmSiteId: 'site-export-ghost',
      legalBasis: LEGAL_BASIS,
    })

    expect(outcome).toEqual({ ok: false, refusal: 'site.not_found' })
  })

  it('purges an offboarded facility — identity, entities, attachment rows and bytes — and proves it clean', async () => {
    const a = await seedFacility('a')
    const before = await proveSitePurged(pool, a.siteId)

    const outcome = await offboardAndPurge(a)

    expect(before).toMatchObject({
      entities: 2,
      identityRows: 2,
      attachmentRows: 1,
      attachmentObjects: 1,
      clean: false,
    })
    expect(outcome).toMatchObject({
      ok: true,
      result: { entities: 2, identityRows: 2, attachmentRows: 1 },
    })
    expect(outcome).toHaveProperty('proof', {
      entities: 0,
      identityRows: 0,
      attachmentRows: 0,
      verificationRows: 0,
      attachmentObjects: 0,
      clean: true,
    })
  })

  it('leaves another facility whole, and still exportable in full, when one is purged', async () => {
    const a = await seedFacility('a')
    const b = await seedFacility('b')

    const outcome = await offboardAndPurge(a)
    const untouched = await proveSitePurged(pool, b.siteId)
    const { manifest } = await exportTo(b)

    expect(outcome).toMatchObject({ ok: true })
    expect(untouched).toMatchObject({
      entities: 2,
      identityRows: 2,
      attachmentRows: 1,
      attachmentObjects: 1,
    })
    expect(manifest.counts).toEqual({
      entities: 2,
      identities: 2,
      attachmentRows: 1,
      attachmentObjects: 1,
      attachmentBytes: 3,
    })
    expect(manifest.complete).toBe(true)
  })

  it('journals the legal basis beside the clean proof', async () => {
    const a = await seedFacility('a')

    await offboardAndPurge(a)
    const { rows } = await pool.query<{ detail: unknown }>(
      `SELECT detail FROM platform_audit_log WHERE site_id = $1 AND action = 'site.purge_on_demand'`,
      [a.siteId],
    )

    expect(rows).toEqual([{ detail: { legalBasis: LEGAL_BASIS, clean: true } }])
  })

  it('treats a second purge of the same facility as a harmless no-op with a clean proof', async () => {
    const a = await seedFacility('a')
    await offboardAndPurge(a)

    const again = await purgeSiteOnDemand(pool, a.siteId, {
      confirmSiteId: a.siteId,
      legalBasis: LEGAL_BASIS,
    })

    expect(again).toMatchObject({
      ok: true,
      result: { entities: 0, identityRows: 0, attachmentRows: 0 },
      proof: { clean: true },
    })
  })
})
