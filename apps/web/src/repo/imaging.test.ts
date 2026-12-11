import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  orderImaging,
  markImagesAcquired,
  recordImagingReport,
  cancelImagingOrder,
  listPendingImagingOrders,
  listRecentReportedImagingOrders,
  listPatientImagingOrders,
  verifyImagingReport,
  ImagingReportEmptyError,
  ImagingReportImmutableError,
  ImagingReportNotSignedError,
  acknowledgeImagingReport,
  imagingReportAwaitsReading,
  listImagingReportsToRead,
} from './imaging'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

// `ItAdmin` holds both imaging:write and imaging:report (senior band).
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}
// A Nurse holds imaging:write (orders) but not imaging:report (interpretation).
const nurseCtx: WriteContext = { ...ctx, userId: 'nurse-1', role: 'Nurse' }

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Imagerie',
    codePrefix: 'IMG',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  db = openDb(`test-imaging-${counter++}`)
  // With no key the sealed fields would read back in the clear and the sealing checks below would
  // pass over a broken repository.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Cissé',
      given: ['Oumou'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

const REQUEST = {
  modality: 'radiography' as const,
  indication: 'Toux fébrile, suspicion de pneumopathie',
}

describe('orderImaging / listPendingImagingOrders', () => {
  it('creates a request (status requested) and lists it as pending', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    expect(o.status).toBe('requested')
    expect(o.modality).toBe('radiography')
    expect((await listPendingImagingOrders(db, repos)).map((x) => x.id)).toEqual([o.id])
  })

  it('seals the clinical indication at rest (only patientId/status/orderedAt stay cleartext)', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    const raw = await db.imagingOrders.get(o.id)
    expect(raw?.enc, 'the row must carry an encrypted envelope').toBeTruthy()
    expect(raw?.indication, 'indication must NOT be in cleartext').toBeUndefined()
    expect(raw?.status).toBe('requested') // status is a cleartext index field
    // Hydrated through the DEK, the indication is present again.
    expect((await repos.imagingOrders.get(o.id))?.indication).toBe(REQUEST.indication)
  })
})

describe('markImagesAcquired', () => {
  it('moves requested → acquired and keeps it pending until reported', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    const acq = await markImagesAcquired(db, repos, o.id, ctx)
    expect(acq.status).toBe('acquired')
    expect((await listPendingImagingOrders(db, repos)).map((x) => x.id)).toEqual([o.id])
  })
})

describe('recordImagingReport', () => {
  it('signs the report (→ reported), stamps a nominative signature, and releases it from pending', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    const reported = await recordImagingReport(
      db,
      repos,
      o.id,
      { findings: 'Opacité alvéolaire base droite', conclusion: 'Pneumopathie basale droite' },
      ctx,
    )
    expect(reported.status).toBe('reported')
    expect(reported.reportConclusion).toBe('Pneumopathie basale droite')
    expect(reported.reportSignature?.signatoryId).toBe(ctx.userId)
    expect(reported.reportSignature?.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await listPendingImagingOrders(db, repos)).toEqual([])
    expect((await listRecentReportedImagingOrders(db, repos)).map((x) => x.id)).toEqual([o.id])
  })

  it('refuses an empty conclusion (a report cannot be signed empty)', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    await expect(
      recordImagingReport(db, repos, o.id, { conclusion: '   ' }, ctx),
    ).rejects.toBeInstanceOf(ImagingReportEmptyError)
  })

  it('clears prior findings on re-report so the seal and the row stay aligned', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    await recordImagingReport(
      db,
      repos,
      o.id,
      { findings: 'Opacité alvéolaire base droite', conclusion: 'Pneumopathie basale droite' },
      ctx,
    )
    const cleared = await recordImagingReport(
      db,
      repos,
      o.id,
      { findings: '', conclusion: 'Contrôle — évolutif favorable' },
      ctx,
    )
    expect(cleared.reportFindings).toBe('')
    expect(cleared.reportConclusion).toBe('Contrôle — évolutif favorable')
    expect(await verifyImagingReport(cleared)).toBe(true)
  })

  it('verifyImagingReport passes on the signed content and FAILS on tampered report text (⛔ §7)', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    const reported = await recordImagingReport(
      db,
      repos,
      o.id,
      { findings: 'Opacité alvéolaire base droite', conclusion: 'Pneumopathie basale droite' },
      ctx,
    )
    // The authentic report matches the seal stamped at signing.
    expect(await verifyImagingReport(reported)).toBe(true)
    // Simulate a forged conclusion smuggled through enc (sealed field, unpoliced by the server):
    // the signature is unchanged, so the recomputed hash must no longer match — display refuses it.
    const forged = { ...reported, reportConclusion: 'Radiographie normale' }
    expect(await verifyImagingReport(forged)).toBe(false)
    // A forged finding is caught too, not just the conclusion.
    const forgedFindings = { ...reported, reportFindings: 'Aucune anomalie' }
    expect(await verifyImagingReport(forgedFindings)).toBe(false)
  })

  it('separates ordering from interpreting: a Nurse may order but not sign a report', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, nurseCtx)
    expect(o.status).toBe('requested') // imaging:write is enough to order
    await expect(recordImagingReport(db, repos, o.id, { conclusion: 'RAS' }, nurseCtx)).rejects.toThrow(
      /imaging:report/,
    )
  })
})

describe('results to read', () => {
  // The nurse orders; a physician reads the images and signs.
  const physicianCtx: WriteContext = {
    ...ctx,
    userId: 'physician-1',
    role: 'Physician',
    userName: 'Dr Lecteur',
  }

  async function signedForNurse(conclusion = 'Pneumopathie basale droite') {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, nurseCtx)
    return recordImagingReport(db, repos, o.id, { conclusion }, physicianCtx)
  }

  it('puts a report signed by someone else in its prescriber’s results to read, and nobody else’s', async () => {
    const order = await signedForNurse()
    expect(imagingReportAwaitsReading(order)).toBe(true)
    expect((await listImagingReportsToRead(db, repos, 'nurse-1')).map((o) => o.id)).toEqual([order.id])
    expect(await listImagingReportsToRead(db, repos, 'physician-1')).toEqual([])
  })

  it('leaves out a request not reported yet, and a report its own prescriber signed', async () => {
    await orderImaging(db, repos, { patientId, ...REQUEST }, nurseCtx)
    const own = await orderImaging(db, repos, { patientId, ...REQUEST }, physicianCtx)
    await recordImagingReport(db, repos, own.id, { conclusion: 'Normal' }, physicianCtx)
    expect(await listImagingReportsToRead(db, repos, 'nurse-1')).toEqual([])
    expect(await listImagingReportsToRead(db, repos, 'physician-1')).toEqual([])
  })

  it('takes a report out once read, recording who read which signed version', async () => {
    const order = await signedForNurse()
    const read = await acknowledgeImagingReport(db, repos, order.id, {
      ...nurseCtx,
      userName: 'Inf. Exemple',
    })
    expect(read.reportAcknowledgement).toMatchObject({
      userId: 'nurse-1',
      userName: 'Inf. Exemple',
      contentHash: order.reportSignature?.contentHash,
    })
    expect(await listImagingReportsToRead(db, repos, 'nurse-1')).toEqual([])
    // Reading again changes nothing: the first reading stands.
    const again = await acknowledgeImagingReport(db, repos, order.id, physicianCtx)
    expect(again.reportAcknowledgement?.userId).toBe('nurse-1')
  })

  it('lets a colleague read for the prescriber', async () => {
    const order = await signedForNurse()
    const colleague: WriteContext = { ...nurseCtx, userId: 'nurse-2' }
    await acknowledgeImagingReport(db, repos, order.id, colleague)
    expect(await listImagingReportsToRead(db, repos, 'nurse-1')).toEqual([])
  })

  it('puts a report back once it is signed again over new content', async () => {
    const order = await signedForNurse()
    await acknowledgeImagingReport(db, repos, order.id, nurseCtx)
    await recordImagingReport(
      db,
      repos,
      order.id,
      { conclusion: 'Pneumopathie bilatérale' },
      physicianCtx,
    )
    const back = await listImagingReportsToRead(db, repos, 'nurse-1')
    expect(back.map((o) => o.id)).toEqual([order.id])
    expect(back[0]?.reportConclusion).toBe('Pneumopathie bilatérale')
  })

  it('keeps the reading inside the sealed envelope', async () => {
    const order = await signedForNurse()
    await acknowledgeImagingReport(db, repos, order.id, nurseCtx)
    const raw = await db.imagingOrders.get(order.id)
    expect(raw?.reportAcknowledgement, 'the reading must not sit beside the envelope').toBeUndefined()
  })

  it('refuses to read a request that has no signed report', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, nurseCtx)
    await expect(acknowledgeImagingReport(db, repos, o.id, nurseCtx)).rejects.toBeInstanceOf(
      ImagingReportNotSignedError,
    )
  })

  it('needs imaging:write, the band that orders', async () => {
    const order = await signedForNurse()
    const desk: WriteContext = { ...ctx, userId: 'desk-1', role: 'MedicalSecretary' }
    await expect(acknowledgeImagingReport(db, repos, order.id, desk)).rejects.toThrow(/imaging:write/)
  })
})

describe('cancelImagingOrder', () => {
  it('cancels a request and drops it from the pending worklist', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    await cancelImagingOrder(db, repos, o.id, ctx)
    expect(await listPendingImagingOrders(db, repos)).toEqual([])
  })

  it('refuses to cancel a request whose report is already signed (a signed document stands)', async () => {
    const o = await orderImaging(db, repos, { patientId, ...REQUEST }, ctx)
    await recordImagingReport(db, repos, o.id, { conclusion: 'Normal' }, ctx)
    await expect(cancelImagingOrder(db, repos, o.id, ctx)).rejects.toBeInstanceOf(
      ImagingReportImmutableError,
    )
  })
})

describe('listPatientImagingOrders', () => {
  it('returns the patient imaging history, most recent first', async () => {
    const a = await orderImaging(
      db,
      repos,
      { patientId, ...REQUEST, orderedAt: '2026-01-01T08:00:00.000Z' },
      ctx,
    )
    const b = await orderImaging(
      db,
      repos,
      { patientId, ...REQUEST, orderedAt: '2026-06-01T08:00:00.000Z' },
      ctx,
    )
    expect((await listPatientImagingOrders(db, repos, patientId)).map((x) => x.id)).toEqual([b.id, a.id])
  })
})
