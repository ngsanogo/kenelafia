import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { ReadGuard } from '@/auth/readGuard'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { prescribe } from './prescriptions'
import { createReportDraft, finalizeReport } from './reports'
import { createCertificateDraft, issueCertificate } from './certificates'

/**
 * A clinician signs under the read guard a real session installs.
 *
 * Reading account rows needs `admin:users`, which a physician does not hold, yet signing a
 * document reads the signer's own account row for their name. Most repo test suites run without
 * a guard and would not catch that mismatch, so these cases run the same paths with the guard
 * set to the physician's session.
 */
let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const physician: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'physician-1',
  userName: 'Dr Awa Diarra',
  role: 'Physician',
}

beforeEach(async () => {
  db = openDb(`test-document-seal-guard-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  // The administrator creates the accounts, as in the facility; then the physician signs in.
  const guard = new ReadGuard()
  guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
  repos = makeRepositories(db, kp, guard)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: physician.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: 'admin-1',
  }
  await db.singletons.put(site)
  await repos.users.create(
    { id: physician.userId, name: 'Dr Awa Diarra', username: 'adiarra', role: 'Physician' },
    { ...physician, userId: 'admin-1', role: 'ItAdmin' },
  )
  const patient = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Modibo'],
      gender: 'male',
      birthDate: '1980-06-30',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    physician,
  )
  patientId = patient.id
  guard.set({ kind: 'session', ctx: { role: 'Physician' } })
})

afterEach(async () => {
  db.close()
  await Dexie.delete(db.name)
})

describe('a physician signs their own documents under the read guard', () => {
  it('issues a prescription sealed under their name', async () => {
    const rx = await prescribe(
      db,
      repos,
      { patientId, lines: [{ label: 'Amlodipine 5 mg', dosage: '1 comprimé le matin' }] },
      physician,
    )

    expect(rx.prescriberId).toBe(physician.userId)
    expect(rx.seal?.signatoryName).toBe('Dr Awa Diarra')
  })

  it('signs a consultation report', async () => {
    const draft = await createReportDraft(
      db,
      repos,
      { patientId, narrative: 'Hypertension stable.' },
      physician,
    )

    const report = await finalizeReport(db, repos, draft.id, {}, physician)

    expect(draft.authorName).toBe('Dr Awa Diarra')
    expect(report.signature?.signatoryName).toBe('Dr Awa Diarra')
  })

  it('issues a medical certificate', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'attendance',
        fields: { templateId: 'attendance', presenceDate: '2026-10-14' },
      },
      physician,
    )

    const issued = await issueCertificate(db, repos, draft.id, physician)

    expect(issued.signature?.signatoryName).toBe('Dr Awa Diarra')
  })
})
