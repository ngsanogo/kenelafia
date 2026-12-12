import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { reidentifyPseudonym, ReasonRequiredError, type ReidentifyContext } from './reidentify'
import { ReidentifyPurposeRequiredError } from '@kenelafia/domain/researchWarehouse'
import { VaultLockedError } from './researchExport'
import { listAccessLog } from './accessLog'
import { ForbiddenError } from '@kenelafia/api-contract'
import { derivePseudonymKey, generateDek, importDek, pseudonymize } from '@/core/keyvault'
import type { Draft, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let pseudonymKey: CryptoKey
const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }
const actor = { siteId: 's', deviceId: 'd', userId: 'u', userName: 'Dr Sup', role: 'ItAdmin' }
function supCtx(): ReidentifyContext {
  return { role: 'ItAdmin', permissionOverrides: null, actor, pseudonymKey }
}

beforeEach(async () => {
  dbName = `test-reid-${dbCounter++}`
  db = openDb(dbName)
  // One session DEK feeds both the repositories and the pseudonym key, as it does at runtime.
  // Without the DEK the patient reads back in the clear and this suite cannot see a sealed field.
  const dek = generateDek()
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(dek))
  repos = makeRepositories(db, kp)
  pseudonymKey = await derivePseudonymKey(dek)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

function patientDraft(): Draft<Patient, never> {
  return {
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1996-01-01',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
  } as Draft<Patient, never>
}

describe('re-identification: gated and audited (§5.4)', () => {
  it('finds the patient from their pseudonym and AUDITS the access with its justification', async () => {
    const p = await repos.patients.create({ ...patientDraft(), readableId: 'CSK-2600042' }, ctx)
    const pseudo = await pseudonymize(pseudonymKey, p.id)

    const match = await reidentifyPseudonym(
      db,
      repos,
      supCtx(),
      pseudo,
      'incidental-finding',
      'Résultat critique à rendre',
    )
    expect(match?.patientId).toBe(p.id)
    expect(match?.readableId).toBe(p.readableId)
    expect(match?.displayName).toBe('Traoré Awa')

    const log = await listAccessLog(db, 100, repos.keyProvider)
    const entry = log.find((e) => e.action === 'reidentify')
    expect(entry?.targetId).toBe(p.id)
    expect(entry?.reason).toBe('purpose=incidental-finding;note=Résultat critique à rendre')
    // At rest, only the id is in clear: never the reason, the record number or the person's name.
    const stored = JSON.stringify(await db.accessLog.toArray())
    expect(stored).toContain(p.id)
    expect(stored).not.toContain('Résultat critique')
    expect(stored).not.toContain('Dr Sup')
    expect(p.readableId).toBeTruthy()
    expect(stored).not.toContain(p.readableId)
  })

  it('unknown pseudonym → null, but the ATTEMPT is audited all the same', async () => {
    const res = await reidentifyPseudonym(
      db,
      repos,
      supCtx(),
      'PSN-0000-0000',
      'study-contact',
      'Vérification',
    )
    expect(res).toBeNull()
    const log = await listAccessLog(db, 100, repos.keyProvider)
    expect(
      log.some(
        (e) => e.action === 'reidentify' && e.reason === 'purpose=study-contact;note=Vérification',
      ),
    ).toBe(true)
  })

  it('justification is mandatory: no silent re-identification', async () => {
    await expect(
      reidentifyPseudonym(db, repos, supCtx(), 'PSN-1', 'study-contact', '   '),
    ).rejects.toBeInstanceOf(ReasonRequiredError)
  })

  it('RBAC: a physician cannot re-identify (hard refusal)', async () => {
    const physician: ReidentifyContext = {
      role: 'Physician',
      permissionOverrides: null,
      actor,
      pseudonymKey,
    }
    await expect(
      reidentifyPseudonym(db, repos, physician, 'PSN-1', 'study-contact', 'motif'),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('locked vault: without the key, re-identification is impossible', async () => {
    const noKey: ReidentifyContext = { role: 'ItAdmin', permissionOverrides: null, actor }
    await expect(
      reidentifyPseudonym(db, repos, noKey, 'PSN-1', 'study-contact', 'motif'),
    ).rejects.toBeInstanceOf(VaultLockedError)
  })

  it('purpose is mandatory and bounded', async () => {
    await expect(reidentifyPseudonym(db, repos, supCtx(), 'PSN-1', '', 'motif')).rejects.toBeInstanceOf(
      ReidentifyPurposeRequiredError,
    )
    await expect(
      reidentifyPseudonym(db, repos, supCtx(), 'PSN-1', 'curiosity', 'motif'),
    ).rejects.toBeInstanceOf(ReidentifyPurposeRequiredError)
  })
})
