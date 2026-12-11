import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { ForbiddenError } from '@kenelafia/api-contract'
import type { BirthRecord, Pregnancy } from '@kenelafia/domain/entities'
import {
  openLabor,
  completeDelivery,
  registerNewborn,
  listActiveLabors,
  listPatientDeliveries,
  InvalidBirthRecordsError,
  DeliveryClosedError,
  AlreadyInLaborError,
} from './deliveries'
import { enrollPatient, findActiveEnrollment, readCurrentStates } from './programs'
import { lostToFollowUpPatients } from './worklist'
import { closePregnancy } from './pregnancy'
import { inTimeZone } from '@/test/timeZone'
import { getAnswer } from '@/clinical/registry'
import {
  liveBirths,
  stillbirths,
  laborDurationMinutes,
  summaryOutcomeCode,
  birthOrderProblems,
} from '@kenelafia/domain/delivery'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let motherId: string
let pregnancyId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Maternité',
    codePrefix: 'MAT',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

const LIVE = (order: number): BirthRecord => ({
  order,
  outcome: 'live-birth',
  sex: 'female',
  birthWeightGrams: 3100,
  apgar1: 8,
  apgar5: 9,
})

beforeEach(async () => {
  db = openDb(`test-deliveries-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Keïta',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1998-05-10',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  motherId = p.id
  const pg = await repos.pregnancies.create(
    { patientId: motherId, status: 'ongoing', lmp: '2025-10-01' } as Partial<Pregnancy> as never,
    ctx,
  )
  pregnancyId = pg.id
})
afterEach(async () => {
  await db.delete()
})

describe('openLabor', () => {
  it('puts the woman on the labour-ward board', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    expect(labor.status).toBe('in-labor')
    expect((await listActiveLabors(db, repos)).map((d) => d.id)).toEqual([labor.id])
  })

  it('seals the obstetric detail at rest', async () => {
    const labor = await openLabor(
      db,
      repos,
      { patientId: motherId, pregnancyId, fetalPresentation: 'Céphalique', laborOnset: 'induced' },
      ctx,
    )
    const raw = await db.deliveries.get(labor.id)
    expect(raw?.enc, 'the row must carry an encrypted envelope').toBeTruthy()
    expect(raw?.fetalPresentation, 'presentation must NOT be in cleartext').toBeUndefined()
    expect(raw?.laborOnset, 'labour onset must NOT be in cleartext').toBeUndefined()
    // FK skeleton stays readable — it links the antenatal record to its outcome.
    expect(raw?.patientId).toBe(motherId)
    expect(raw?.pregnancyId).toBe(pregnancyId)
    expect(raw?.status).toBe('in-labor')
    expect((await repos.deliveries.get(labor.id))?.fetalPresentation).toBe('Céphalique')
  })

  it('refuses a caller without clinical:write', async () => {
    const cashier: WriteContext = { ...ctx, userId: 'cash-1', role: 'Cashier' }
    await expect(openLabor(db, repos, { patientId: motherId }, cashier)).rejects.toBeInstanceOf(
      ForbiddenError,
    )
  })

  it('refuses a second in-labor row for the same woman', async () => {
    await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    await expect(openLabor(db, repos, { patientId: motherId }, ctx)).rejects.toBeInstanceOf(
      AlreadyInLaborError,
    )
    expect(await listActiveLabors(db, repos)).toHaveLength(1)
  })
})

describe('completeDelivery', () => {
  inTimeZone('UTC')

  it('closes the labour AND the pregnancy in one operation', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    await completeDelivery(
      db,
      repos,
      labor.id,
      {
        deliveredAt: '2026-07-04T03:20:00.000Z',
        deliveryMode: 'VOIE_BASSE_SPONTANEE',
        births: [LIVE(1)],
        estimatedBloodLossMl: 250,
      },
      ctx,
    )
    // One call writes both so the pregnancy summary cannot disagree with the delivery detail.
    const pg = await repos.pregnancies.get(pregnancyId)
    expect(pg?.status).toBe('completed')
    expect(pg?.deliveryDate).toBe('2026-07-04')
    expect(pg?.deliveryMode).toBe('VOIE_BASSE_SPONTANEE')
    expect(pg?.deliveryOutcome).toBe('NE_VIVANT')
    expect(await listActiveLabors(db, repos)).toEqual([])
  })

  it('closes the CPN pathway so Accueil cannot mark her lost to follow-up', async () => {
    const enrollment = await enrollPatient(
      db,
      repos,
      { patientId: motherId, programId: 'cpn', subjectId: pregnancyId },
      ctx,
    )
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    await completeDelivery(
      db,
      repos,
      labor.id,
      { deliveredAt: '2026-07-04T03:20:00.000Z', births: [LIVE(1)] },
      ctx,
    )
    expect(await findActiveEnrollment(db, repos, motherId, 'cpn', pregnancyId)).toBeUndefined()
    const closed = (await repos.programEnrollments.get(enrollment.id))!
    expect(closed.exitedAt).toBe('2026-07-04')
    const states = await readCurrentStates(db, repos, closed)
    expect(states.find((s) => s.workflowCode === 'suivi')?.stateCode).toBe('accouchee')
    expect(await lostToFollowUpPatients(db, repos, new Set(), '2026-10-01T09:00:00Z', ctx)).toEqual([])
  })

  it('records BOTH twins with their own outcome — the case a single summary code destroyed', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    const done = await completeDelivery(
      db,
      repos,
      labor.id,
      {
        births: [
          LIVE(1),
          { order: 2, outcome: 'stillbirth-fresh', sex: 'male', birthWeightGrams: 2400 },
        ],
        deliveryMode: 'VOIE_BASSE_SPONTANEE',
      },
      ctx,
    )
    expect(liveBirths(done)).toHaveLength(1)
    expect(stillbirths(done)).toHaveLength(1)
    // Pregnancy summary is lossy by design; per-birth truth stays on the delivery.
    expect((await repos.pregnancies.get(pregnancyId))?.deliveryOutcome).toBe('NE_VIVANT')
    expect(done.births?.map((b) => b.outcome)).toEqual(['live-birth', 'stillbirth-fresh'])
  })

  it('REFUSES incoherent birth order rather than storing it', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    await expect(
      completeDelivery(db, repos, labor.id, { births: [LIVE(1), LIVE(1)] }, ctx),
    ).rejects.toBeInstanceOf(InvalidBirthRecordsError)
    expect((await repos.deliveries.get(labor.id))?.status).toBe('in-labor')
    expect((await repos.pregnancies.get(pregnancyId))?.status).toBe('ongoing')
  })

  it('refuses to close an already completed delivery', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    await completeDelivery(db, repos, labor.id, { births: [LIVE(1)] }, ctx)
    await expect(
      completeDelivery(db, repos, labor.id, { births: [LIVE(1)] }, ctx),
    ).rejects.toBeInstanceOf(DeliveryClosedError)
  })

  it('records a delivery with no antenatal record (a woman arriving in labour)', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId }, ctx)
    const done = await completeDelivery(db, repos, labor.id, { births: [LIVE(1)] }, ctx)
    expect(done.status).toBe('completed')
  })

  it('clears labour notes when complete sends an empty string (not a silent keep)', async () => {
    const labor = await openLabor(
      db,
      repos,
      { patientId: motherId, notes: 'Wrong labour note to erase' },
      ctx,
    )
    expect(labor.notes).toBe('Wrong labour note to erase')
    const done = await completeDelivery(db, repos, labor.id, { births: [LIVE(1)], notes: '' }, ctx)
    expect(done.notes ?? '').toBe('')
    const reloaded = await repos.deliveries.get(labor.id)
    expect(reloaded?.notes ?? '').toBe('')
  })

  it('keeps labour notes when complete omits notes (undefined is not a clear)', async () => {
    const labor = await openLabor(
      db,
      repos,
      { patientId: motherId, notes: 'Partogram note to keep' },
      ctx,
    )
    const done = await completeDelivery(db, repos, labor.id, { births: [LIVE(1)] }, ctx)
    expect(done.notes).toBe('Partogram note to keep')
  })
})

describe('completeDelivery, west of UTC', () => {
  inTimeZone('Pacific/Pago_Pago')

  it('dates the delivery on the local day, the evening before the UTC day', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)

    await completeDelivery(
      db,
      repos,
      labor.id,
      { births: [LIVE(1)], deliveredAt: '2026-07-04T03:20:00.000Z' },
      ctx,
    )

    expect((await repos.pregnancies.get(pregnancyId))?.deliveryDate).toBe('2026-07-03')
  })
})

describe('registerNewborn', () => {
  inTimeZone('UTC')

  it('creates the baby as a real patient and links both ways', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
    await completeDelivery(
      db,
      repos,
      labor.id,
      { births: [LIVE(1)], deliveredAt: '2026-07-04T03:20:00.000Z' },
      ctx,
    )
    const { newborn, delivery } = await registerNewborn(
      db,
      repos,
      { deliveryId: labor.id, birthOrder: 1, family: 'Keïta', given: ['Fatoumata'], gender: 'female' },
      ctx,
    )
    expect(newborn.motherId).toBe(motherId)
    expect(newborn.birthDate).toBe('2026-07-04')
    expect(delivery.births?.[0].newbornPatientId).toBe(newborn.id)
  })

  it('REFUSES to give a stillbirth a patient chart', async () => {
    // A patient record implies appointments and a vaccination schedule — not for a stillbirth.
    const labor = await openLabor(db, repos, { patientId: motherId }, ctx)
    await completeDelivery(
      db,
      repos,
      labor.id,
      { births: [{ order: 1, outcome: 'stillbirth-macerated' }] },
      ctx,
    )
    await expect(
      registerNewborn(
        db,
        repos,
        { deliveryId: labor.id, birthOrder: 1, family: 'Keïta', given: ['X'], gender: 'unknown' },
        ctx,
      ),
    ).rejects.toBeInstanceOf(InvalidBirthRecordsError)
  })

  it('refuses to register the same birth twice', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId }, ctx)
    await completeDelivery(db, repos, labor.id, { births: [LIVE(1)] }, ctx)
    const args = {
      deliveryId: labor.id,
      birthOrder: 1,
      family: 'Keïta',
      given: ['Fatoumata'],
      gender: 'female' as const,
    }
    await registerNewborn(db, repos, args, ctx)
    await expect(registerNewborn(db, repos, args, ctx)).rejects.toBeInstanceOf(InvalidBirthRecordsError)
  })
})

describe('listing', () => {
  it('lists a woman obstetric history most recent first', async () => {
    const first = await openLabor(db, repos, { patientId: motherId }, ctx)
    await completeDelivery(
      db,
      repos,
      first.id,
      { births: [LIVE(1)], deliveredAt: '2024-01-01T00:00:00.000Z' },
      ctx,
    )
    const second = await openLabor(db, repos, { patientId: motherId }, ctx)
    await completeDelivery(
      db,
      repos,
      second.id,
      { births: [LIVE(1)], deliveredAt: '2026-07-04T00:00:00.000Z' },
      ctx,
    )
    expect((await listPatientDeliveries(db, repos, motherId)).map((d) => d.id)).toEqual([
      second.id,
      first.id,
    ])
  })
})

describe('pure delivery logic', () => {
  it('returns undefined for an unknown labour duration, never zero', () => {
    // Unknown length and zero minutes are different facts; collapsing them falsifies duration stats.
    expect(laborDurationMinutes({ deliveredAt: '2026-07-04T03:00:00.000Z' })).toBeUndefined()
    expect(laborDurationMinutes({ laborOnsetAt: '2026-07-04T00:00:00.000Z' })).toBeUndefined()
    expect(
      laborDurationMinutes({
        laborOnsetAt: '2026-07-04T00:00:00.000Z',
        deliveredAt: '2026-07-04T06:30:00.000Z',
      }),
    ).toBe(390)
  })

  it('refuses a negative duration rather than reporting it', () => {
    expect(
      laborDurationMinutes({
        laborOnsetAt: '2026-07-04T06:00:00.000Z',
        deliveredAt: '2026-07-04T03:00:00.000Z',
      }),
    ).toBeUndefined()
  })

  it('summarises outcomes with "any live birth wins"', () => {
    expect(summaryOutcomeCode({ births: [] })).toBe('NON_CONNUE')
    expect(summaryOutcomeCode({ births: [LIVE(1)] })).toBe('NE_VIVANT')
    expect(summaryOutcomeCode({ births: [{ order: 1, outcome: 'stillbirth-macerated' }] })).toBe(
      'MORT_NE_AVANT_TRAVAIL',
    )
    expect(
      summaryOutcomeCode({
        births: [
          { order: 1, outcome: 'stillbirth-fresh' },
          { order: 2, outcome: 'stillbirth-macerated' },
        ],
      }),
    ).toBe('MORT_NE_PENDANT_TRAVAIL')
  })

  it('summarises only into answers the pregnancy-outcome list carries', () => {
    const summaries = [
      summaryOutcomeCode({ births: [] }),
      summaryOutcomeCode({ births: [LIVE(1)] }),
      summaryOutcomeCode({ births: [{ order: 1, outcome: 'stillbirth-fresh' }] }),
      summaryOutcomeCode({ births: [{ order: 1, outcome: 'stillbirth-macerated' }] }),
    ]
    for (const code of summaries) expect(getAnswer('VS_ISSUE_GROSSESSE', code), code).toBeDefined()
  })

  it('catches a gap in birth order, not only a duplicate', () => {
    expect(birthOrderProblems([LIVE(1), LIVE(2)])).toEqual([])
    expect(birthOrderProblems([LIVE(1), LIVE(3)])).toContain('birth order must be 1..2')
  })
})

/**
 * A birth is several writes, each its own transaction: a power cut, or a write that fails, can fall
 * between two. What closes the action is written last, so the screens still offer it, and doing it
 * again does only what is missing.
 */
describe('cut off part-way, by a power cut or a write that fails', () => {
  inTimeZone('UTC')

  async function labourOnAPathway() {
    await enrollPatient(
      db,
      repos,
      { patientId: motherId, programId: 'cpn', subjectId: pregnancyId },
      ctx,
    )
    return openLabor(db, repos, { patientId: motherId, pregnancyId }, ctx)
  }
  const outcome = { deliveredAt: '2026-07-04T03:20:00.000Z', births: [LIVE(1)] }

  it('keeps the labour on the board when the pregnancy could not be closed, and completes it again', async () => {
    const labor = await labourOnAPathway()
    const cut = vi.spyOn(repos.pregnancies, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(completeDelivery(db, repos, labor.id, outcome, ctx)).rejects.toThrow('power cut')
    cut.mockRestore()
    expect((await listActiveLabors(db, repos)).map((d) => d.id)).toEqual([labor.id])

    await completeDelivery(db, repos, labor.id, outcome, ctx)
    expect((await repos.pregnancies.get(pregnancyId))?.status).toBe('completed')
    expect(await findActiveEnrollment(db, repos, motherId, 'cpn', pregnancyId)).toBeUndefined()
    expect(await listActiveLabors(db, repos)).toEqual([])
  })

  it('completes again after a cut at the delivery itself, with what was typed the second time', async () => {
    const labor = await labourOnAPathway()
    const cut = vi.spyOn(repos.deliveries, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(
      completeDelivery(db, repos, labor.id, { ...outcome, deliveryMode: 'VOIE_BASSE_SPONTANEE' }, ctx),
    ).rejects.toThrow('power cut')
    cut.mockRestore()

    await completeDelivery(db, repos, labor.id, { ...outcome, deliveryMode: 'VOIE_HAUTE' }, ctx)
    expect((await repos.deliveries.get(labor.id))?.status).toBe('completed')
    expect((await repos.pregnancies.get(pregnancyId))?.deliveryMode).toBe('VOIE_HAUTE')
  })

  it('registers the newborn once when the link could not be written', async () => {
    const labor = await openLabor(db, repos, { patientId: motherId }, ctx)
    await completeDelivery(db, repos, labor.id, outcome, ctx)
    const args = {
      deliveryId: labor.id,
      birthOrder: 1,
      family: 'Keïta',
      given: ['Fatoumata'],
      gender: 'female' as const,
    }
    const cut = vi.spyOn(repos.deliveries, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(registerNewborn(db, repos, args, ctx)).rejects.toThrow('power cut')
    cut.mockRestore()

    const { newborn, delivery } = await registerNewborn(db, repos, args, ctx)
    const children = (await repos.patients.listActive()).filter((p) => p.motherId === motherId)
    expect(children.map((p) => p.id)).toEqual([newborn.id])
    expect(delivery.births?.[0].newbornPatientId).toBe(newborn.id)
  })

  it('leaves the pregnancy open when its pathway could not be closed, so it is closed again', async () => {
    await enrollPatient(
      db,
      repos,
      { patientId: motherId, programId: 'cpn', subjectId: pregnancyId },
      ctx,
    )
    const close = { outcome: 'aborted' as const }
    const cut = vi
      .spyOn(repos.programEnrollments, 'update')
      .mockRejectedValueOnce(new Error('power cut'))
    await expect(closePregnancy(db, repos, pregnancyId, close, ctx)).rejects.toThrow('power cut')
    cut.mockRestore()
    expect((await repos.pregnancies.get(pregnancyId))?.status).toBe('ongoing')

    await closePregnancy(db, repos, pregnancyId, close, ctx)
    expect((await repos.pregnancies.get(pregnancyId))?.status).toBe('aborted')
    expect(await findActiveEnrollment(db, repos, motherId, 'cpn', pregnancyId)).toBeUndefined()
  })
})
