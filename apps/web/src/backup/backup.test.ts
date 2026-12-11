/**
 * This suite writes SEALED, under a session DEK.
 *
 * A backup carries sealed rows as they lie, meta and HLC in the clear (which is all the LWW merge
 * needs), and the container itself is encrypted under a passphrase. Re-opening sealed rows into the
 * backup would put PHI in cleartext inside it.
 *
 * Both the source and target databases need a key provider unlocked: the repository refuses to
 * write a sealed row with no key (`SealedRecordLockedError`), and reading the restored patient back
 * must go THROUGH the repository, since `family` is sealed and a raw `get` would prove nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { ensureDevice } from '@/app/runtime'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { openPregnancy } from '@/repo/pregnancy'
import { startEncounter, recordObservation } from '@/repo/clinical'
import { exportBackup, importBackup, restoreBackup } from './backup'
import { BackupDecryptError } from './crypto'
import { canonicalJson, sha256Hex } from '@/core/keyvault'

let counter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}
const PASS = 'phrase-secrète-longue-2026'

async function seed(d: KenelafiaDB, r: Repositories) {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await d.singletons.put(site)
  const p = await r.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  const preg = await openPregnancy(d, r, p.id, { lmp: '2026-01-01' }, ctx)
  const enc = await startEncounter(
    d,
    r,
    {
      patientId: p.id,
      pregnancyId: preg.id,
      typeCode: 'CPN1',
      typeLabel: '1re CPN',
      at: '2026-04-01',
      lmp: '2026-01-01',
    },
    ctx,
  )
  await recordObservation(
    d,
    r,
    {
      encounterId: enc.id,
      patientId: p.id,
      pregnancyId: preg.id,
      conceptCode: 'poids',
      value: 60,
      effectiveDateTime: '2026-04-01',
    },
    ctx,
  )
  return p
}

beforeEach(async () => {
  dbName = `test-backup-${counter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed(db, repos)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('Encrypted backup — round-trip', () => {
  it('exports, decrypts and verifies the digest', async () => {
    const { container } = await exportBackup(db, 'device-1', PASS, nowIso())
    expect(container.format).toBe('kenelafia-encrypted-backup')
    const { bundle, digestOk } = await importBackup(container, PASS)
    expect(digestOk).toBe(true)
    expect(bundle.counts.patients).toBe(1)
    expect(bundle.counts.observations).toBe(1)
  })

  it('rejects an incorrect passphrase', async () => {
    const { container } = await exportBackup(db, 'device-1', PASS, nowIso())
    await expect(importBackup(container, 'mauvaise-phrase')).rejects.toBeInstanceOf(BackupDecryptError)
  })

  it('detects tampering with the encrypted content', async () => {
    const { container } = await exportBackup(db, 'device-1', PASS, nowIso())
    const tampered = { ...container, ciphertext: container.ciphertext.slice(0, -4) + 'AAAA' }
    await expect(importBackup(tampered, PASS)).rejects.toBeInstanceOf(BackupDecryptError)
  })

  it('decrypts with the RECOVERY KEY when the passphrase is forgotten', async () => {
    const { container, recoveryKey } = await exportBackup(db, 'device-1', PASS, nowIso())
    expect(recoveryKey).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4})+$/)
    const { bundle, digestOk } = await importBackup(container, recoveryKey)
    expect(digestOk).toBe(true)
    expect(bundle.counts.patients).toBe(1)
  })

  it('the recovery key tolerates case and separators', async () => {
    const { container, recoveryKey } = await exportBackup(db, 'device-1', PASS, nowIso())
    const messy = recoveryKey.toLowerCase().replace(/-/g, ' ')
    const { digestOk } = await importBackup(container, messy)
    expect(digestOk).toBe(true)
  })

  it('refuses a container format version this build does not know', async () => {
    const { container } = await exportBackup(db, 'device-1', PASS, nowIso())
    const other = { ...container, v: 1 } as unknown as typeof container
    await expect(importBackup(other, PASS)).rejects.toThrow(/Unsupported backup container version/)
  })

  it('rejects a secret that is neither the passphrase nor the recovery key', async () => {
    const { container } = await exportBackup(db, 'device-1', PASS, nowIso())
    await expect(importBackup(container, 'ni-l-un-ni-l-autre')).rejects.toBeInstanceOf(
      BackupDecryptError,
    )
  })

  it('restores into a blank database while preserving the local device identity', async () => {
    const { container } = await exportBackup(db, 'device-1', PASS, nowIso())
    const { bundle, digestOk } = await importBackup(container, PASS)
    expect(digestOk).toBe(true)

    const targetName = `test-restore-${counter++}`
    const target = openDb(targetName)
    const localDevice = await ensureDevice(target) // target device's own identity
    const stats = await restoreBackup(target, bundle)
    expect(stats.applied).toBeGreaterThan(0)

    expect(await target.patients.count()).toBe(1)
    expect(await target.observations.count()).toBe(1)
    // The local device identity was NOT overwritten by the backup's.
    const device = await target.singletons.get(SINGLETON.device)
    expect((device as { deviceId: string }).deviceId).toBe(localDevice.deviceId)
    // The site was indeed restored.
    expect(await target.singletons.get(SINGLETON.site)).toBeDefined()

    target.close()
    await Dexie.delete(targetName)
  })

  it('restore rejects a bundle whose digest is invalid (corruption)', async () => {
    const { bundle } = await importBackup(
      (await exportBackup(db, 'device-1', PASS, nowIso())).container,
      PASS,
    )
    // Alter the content without recomputing the digest → integrity broken.
    const corrupted = { ...bundle, payload: { ...bundle.payload, patients: [] } }
    const targetName = `test-restore-${counter++}`
    const target = openDb(targetName)
    await expect(restoreBackup(target, corrupted)).rejects.toThrow(/Invalid digest|corrupted/)
    target.close()
    await Dexie.delete(targetName)
  })

  it('restore rejects a schema more recent than the application', async () => {
    const { bundle } = await importBackup(
      (await exportBackup(db, 'device-1', PASS, nowIso())).container,
      PASS,
    )
    const future = { ...bundle, schemaVersion: bundle.schemaVersion + 1 }
    // Recompute the digest to isolate the version check (otherwise the digest would fail first).
    future.digest = await sha256Hex(canonicalJson(future.payload))
    const targetName = `test-restore-${counter++}`
    const target = openDb(targetName)
    await expect(restoreBackup(target, future)).rejects.toThrow(/newer application|schema/)
    target.close()
    await Dexie.delete(targetName)
  })

  it('LWW merge: does not overwrite a more recent local write', async () => {
    const patient = (await db.patients.toArray())[0]
    const { bundle } = await importBackup(
      (await exportBackup(db, 'device-1', PASS, nowIso())).container,
      PASS,
    )

    // The target has a MORE recent version of the same patient (higher HLC).
    const targetName = `test-restore-${counter++}`
    const target = openDb(targetName)
    // The target station is unlocked too — same DEK. Without it, `tRepos.patients.update` hits a
    // SEALED row with no key and (correctly) refuses: that refusal is the repository working, not a
    // backup defect.
    const tRepos = makeRepositories(target, kp)
    await target.singletons.put({
      key: SINGLETON.site,
      siteId: ctx.siteId,
      name: 'CSCOM',
      codePrefix: 'CSK',
      createdAt: nowIso(),
      enrolledBy: ctx.userId,
    })
    // Recreate the patient with the same id then update it → HLC more recent than the backup.
    await target.patients.put({ ...patient, family: 'Diallo' })
    await tRepos.patients.update(patient.id, { family: 'Koné' }, ctx)

    await restoreBackup(target, bundle)
    // Read back THROUGH the repository: `family` is sealed, so a raw `target.patients.get` would
    // hand back a row with no name and prove nothing.
    const after = await tRepos.patients.get(patient.id)
    expect(after?.family).toBe('Koné') // the recent local version survives

    target.close()
    await Dexie.delete(targetName)
  })
})
