import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { verifyCertificateIntegrity } from '@/clinical/certificateSeal'
import { ForbiddenError } from '@kenelafia/api-contract'
import {
  allocateCertificateNumber,
  CertificateNotDraftError,
  createCertificateDraft,
  issueCertificate,
  listPatientCertificates,
  updateCertificateDraft,
} from './certificates'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const AUTHOR = 'author-1'
const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: AUTHOR, role: 'Physician' }
const clerkCtx: WriteContext = {
  ...ctx,
  userId: 'clerk-1',
  role: 'MedicalSecretary',
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: AUTHOR,
  }
  await db.singletons.put(site)
}

async function seedUser(id: string, name: string, role: WriteContext['role']) {
  await repos.users.create({ id, name, username: id, role }, { ...ctx, userId: id, role })
}

beforeEach(async () => {
  db = openDb(`test-certificates-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  await seedUser(AUTHOR, 'Dr Alpha', 'Physician')
  await seedUser('clerk-1', 'Clerk', 'MedicalSecretary')
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1992-05-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})

afterEach(async () => {
  vi.restoreAllMocks()
  db.close()
  await db.delete()
})

describe('certificates repo', () => {
  it('draft → issue allocates a monotonic registry number and seals integrity', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'sick-leave',
        fields: {
          templateId: 'sick-leave',
          startDate: '2026-07-21',
          endDate: '2026-07-25',
        },
      },
      ctx,
    )
    expect(draft.status).toBe('draft')
    expect(draft.readableId).toBeUndefined()

    const issued = await issueCertificate(db, repos, draft.id, ctx)
    expect(issued.status).toBe('issued')
    expect(issued.readableId).toMatch(/^C-\d{2}-(P\d{2,}|X[0-9A-F]{4})-\d{4}$/)
    expect(issued.signature).toBeDefined()
    expect(await verifyCertificateIntegrity(issued)).toBe(true)

    const second = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'attendance',
        fields: { templateId: 'attendance', presenceDate: '2026-07-22' },
      },
      ctx,
    )
    const issued2 = await issueCertificate(db, repos, second.id, ctx)
    expect(issued.readableId).toMatch(/^C-\d{2}-(P\d{2,}|X[0-9A-F]{4})-\d{4}$/)
    expect(issued2.readableId).toMatch(/^C-\d{2}-(P\d{2,}|X[0-9A-F]{4})-\d{4}$/)
    const n1 = Number(issued.readableId!.slice(-4))
    const n2 = Number(issued2.readableId!.slice(-4))
    expect(n2).toBe(n1 + 1)
  })

  it('allocates distinct numbers under a concurrent race (no duplicate register number)', async () => {
    // Ten simultaneous allocations against one site/year counter. The read-modify-write must be
    // atomic, or two clinicians issuing at once could mint the same register number unnoticed,
    // since readableId is non-unique.
    const numbers = await Promise.all(
      Array.from({ length: 10 }, () => allocateCertificateNumber(db, ctx.siteId)),
    )
    expect(new Set(numbers).size).toBe(10)
  })

  it('numbers certificates in the workstation’s series, so two workstations never issue the same one', async () => {
    const yy = nowIso().slice(2, 4)
    // The same database standing in for two workstations: each station keeps its own count.
    await db.singletons.put({
      key: SINGLETON.device,
      deviceId: 'device-1',
      createdAt: nowIso(),
      stationNo: 1,
    })
    const atDesk = await allocateCertificateNumber(db, ctx.siteId)
    await db.singletons.put({
      key: SINGLETON.device,
      deviceId: 'device-2',
      createdAt: nowIso(),
      stationNo: 2,
    })
    const inRoom = await allocateCertificateNumber(db, ctx.siteId)
    expect(atDesk).toBe(`C-${yy}-P01-0001`)
    expect(inRoom).toBe(`C-${yy}-P02-0001`)
  })

  it('clearing a draft note erases it instead of a silent undefined no-op', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'sick-leave',
        fields: { templateId: 'sick-leave', startDate: '2026-07-21', endDate: '2026-07-25' },
        notes: 'temporary note to be removed',
      },
      ctx,
    )
    expect(draft.notes).toBe('temporary note to be removed')

    const cleared = await updateCertificateDraft(db, repos, draft.id, { notes: '  ' }, ctx)
    expect(cleared.notes ?? '').toBe('')

    // And it is really gone from storage — not just from the returned object.
    const reloaded = await repos.certificates.get(draft.id)
    expect(reloaded?.notes ?? '').toBe('')
  })

  it('a cut after allocating the number gives it back so issuing again reuses it', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'attendance',
        fields: { templateId: 'attendance', presenceDate: '2026-07-21' },
      },
      ctx,
    )
    const cut = vi.spyOn(repos.certificates, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(issueCertificate(db, repos, draft.id, ctx)).rejects.toThrow('power cut')
    cut.mockRestore()

    // Without the release the counter would already be at 2 and this would be …-0002.
    const issued = await issueCertificate(db, repos, draft.id, ctx)
    expect(issued.readableId).toMatch(/-0001$/)
    expect(issued.status).toBe('issued')
  })

  it('refuses to mutate an issued certificate', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'attendance',
        fields: { templateId: 'attendance', presenceDate: '2026-07-21' },
      },
      ctx,
    )
    const issued = await issueCertificate(db, repos, draft.id, ctx)
    await expect(
      updateCertificateDraft(
        db,
        repos,
        issued.id,
        { fields: { templateId: 'attendance', presenceDate: '2026-07-22' } },
        ctx,
      ),
    ).rejects.toBeInstanceOf(CertificateNotDraftError)
    await expect(issueCertificate(db, repos, issued.id, ctx)).rejects.toBeInstanceOf(
      CertificateNotDraftError,
    )
  })

  it('refuses incomplete fields at issue', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'sick-leave',
        fields: { templateId: 'sick-leave', startDate: '', endDate: '' },
      },
      ctx,
    )
    await expect(issueCertificate(db, repos, draft.id, ctx)).rejects.toMatchObject({
      code: 'INVALID_CERTIFICATE_FIELDS',
    })
  })

  it('RBAC: a secretary cannot issue a certificate', async () => {
    await expect(
      createCertificateDraft(
        db,
        repos,
        {
          patientId,
          templateId: 'fitness',
          fields: {
            templateId: 'fitness',
            examinedOn: '2026-07-21',
            conclusion: 'fit',
          },
        },
        clerkCtx,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('lists certificates for the patient chart', async () => {
    const draft = await createCertificateDraft(
      db,
      repos,
      {
        patientId,
        templateId: 'fitness',
        fields: {
          templateId: 'fitness',
          examinedOn: '2026-07-21',
          conclusion: 'fit',
        },
      },
      ctx,
    )
    await issueCertificate(db, repos, draft.id, ctx)
    const listed = await listPatientCertificates(db, repos, patientId)
    expect(listed).toHaveLength(1)
    expect(listed[0]?.status).toBe('issued')
  })
})
