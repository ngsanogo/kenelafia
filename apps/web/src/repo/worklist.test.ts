import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inTimeZone } from '@/test/timeZone'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { InvoiceLine } from '@kenelafia/domain/entities'
import { nowIso } from '@/core/clock'
import { createAppointment, updateAppointmentStatus } from './appointments'
import { createInvoice, recordPayment, voidInvoice } from './billing'
import {
  overdueAppointments,
  appointmentsToConfirm,
  outstandingInvoices,
  lostToFollowUpPatients,
  overdueImmunizationRecalls,
  worklistBadgeCount,
  worklistCounts,
} from './worklist'
import { enrollPatient } from './programs'
import { startEncounter } from './clinical'
import { mergePatients } from './patients'
import { recordImmunization } from './immunizations'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let dbName: string
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const NOW = '2026-07-13T10:00:00.000Z'
const PAST = '2026-07-10T09:00:00.000Z'
const SOON = '2026-07-14T09:00:00.000Z'
const HORIZON_END = '2026-07-20T00:00:00.000Z'
const FAR = '2026-08-15T09:00:00.000Z'

const LINE = (unitPriceXof: number): InvoiceLine => ({
  tariffCode: 'CONSULT-GEN',
  label: 'Consultation',
  category: 'consultation',
  unitPriceXof,
  quantity: 1,
})

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  dbName = `test-worklist-${counter++}`
  db = openDb(dbName)
  // Repositories built with a DEK, as in production: with no key, sealed fields write in
  // plaintext and read back off the raw row, so the suite would stay green on broken encryption.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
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

async function appt(scheduledStart: string, status: 'booked' | 'completed' | 'cancelled' | 'no-show') {
  const a = await createAppointment(
    db,
    repos,
    { patientId, programId: 'general-medicine', scheduledStart },
    ctx,
  )
  if (status !== 'booked') await updateAppointmentStatus(db, repos, a.id, status, ctx)
  return a
}

describe('overdueAppointments — past appointments that were never honoured', () => {
  it('keeps only booked/checked-in appointments whose time has passed', async () => {
    const overdue = await appt(PAST, 'booked')
    await appt(PAST, 'completed') // honoured → excluded
    await appt(PAST, 'cancelled') // cancelled → excluded
    await appt(SOON, 'booked') // in the future → excluded

    const res = await overdueAppointments(db, NOW, new Set())
    expect(res.map((a) => a.id)).toEqual([overdue.id])
  })

  it('drops appointments of an excluded (deceased) patient', async () => {
    await appt(PAST, 'booked')
    const res = await overdueAppointments(db, NOW, new Set([patientId]))
    expect(res).toEqual([])
  })
})

describe('overdueAppointments — on the local wall clock, far from UTC', () => {
  inTimeZone('Pacific/Kiritimati')
  // 10:00 on 13 July in Kiritimati (UTC+14) is 20:00 on 12 July in UTC.
  const LOCAL_TEN = '2026-07-12T20:00:00.000Z'

  it('calls a slot overdue once its local time has passed, not by the UTC instant', async () => {
    const missed = await appt('2026-07-13T09:00:00', 'booked')
    await appt('2026-07-13T11:00:00', 'booked')

    const res = await overdueAppointments(db, LOCAL_TEN, new Set())

    expect(res.map((a) => a.id)).toEqual([missed.id])
  })

  it('leaves a patient checked in today to the waiting room, and lists one left from a past day', async () => {
    const waiting = await appt('2026-07-13T09:00:00', 'booked')
    const forgotten = await appt('2026-07-12T09:00:00', 'booked')
    for (const a of [waiting, forgotten]) {
      await updateAppointmentStatus(db, repos, a.id, 'checked-in', ctx)
    }

    const res = await overdueAppointments(db, LOCAL_TEN, new Set())

    expect(res.map((a) => a.id)).toEqual([forgotten.id])
  })
})

describe('appointmentsToConfirm — upcoming appointments inside the window', () => {
  it('keeps only booked appointments within [now, horizon)', async () => {
    const soon = await appt(SOON, 'booked')
    await appt(PAST, 'booked') // in the past → excluded
    await appt(FAR, 'booked') // beyond the horizon → excluded

    const res = await appointmentsToConfirm(db, NOW, HORIZON_END, new Set())
    expect(res.map((a) => a.id)).toEqual([soon.id])
  })

  it('drops appointments of an excluded (deceased) patient', async () => {
    await appt(SOON, 'booked')
    const res = await appointmentsToConfirm(db, NOW, HORIZON_END, new Set([patientId]))
    expect(res).toEqual([])
  })
})

describe('outstandingInvoices — unpaid invoices', () => {
  it('keeps issued invoices with a balance > 0, largest balance first', async () => {
    // Partial: 5000 due, 2000 paid → 3000 left.
    const partial = await createInvoice(db, repos, { patientId, lines: [LINE(5000)] }, ctx)
    await recordPayment(db, repos, { invoiceId: partial.id, method: 'cash', amountXof: 2000 }, ctx)
    // Settled: 2000 due, 2000 paid → excluded.
    const paid = await createInvoice(db, repos, { patientId, lines: [LINE(2000)] }, ctx)
    await recordPayment(db, repos, { invoiceId: paid.id, method: 'cash', amountXof: 2000 }, ctx)
    // Unpaid: 1500 due, nothing paid → 1500 left.
    const unpaid = await createInvoice(db, repos, { patientId, lines: [LINE(1500)] }, ctx)
    // Voided: excluded even though unpaid.
    const voided = await createInvoice(db, repos, { patientId, lines: [LINE(9000)] }, ctx)
    await voidInvoice(db, repos, voided.id, 'Erreur', ctx)

    const res = await outstandingInvoices(db, repos)
    expect(res.map((r) => r.invoice.id)).toEqual([partial.id, unpaid.id])
    expect(res.map((r) => r.balanceXof)).toEqual([3000, 1500])
    expect(res[0].status).toBe('partial')
    expect(res[1].status).toBe('unpaid')
  })
})

describe('lostToFollowUpPatients — ANC inactivity sweep on Accueil', () => {
  it('sweeps and lists a woman past the inactivity window', async () => {
    await enrollPatient(db, repos, { patientId, programId: 'cpn' }, ctx)
    await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: 'CPN 1', at: '2026-02-01T09:00:00Z' },
      ctx,
    )

    const rows = await lostToFollowUpPatients(db, repos, new Set(), '2026-04-10T09:00:00Z', ctx)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ patientId, programId: 'cpn' })
    // The desk says when she was last seen, not the morning the sweep noticed.
    expect(rows[0].lastVisitAt).toMatch(/^2026-02-01/)
    expect(rows[0].since).toMatch(/^2026-04-10/)
  })

  it('returns already-flagged women even without write permission', async () => {
    await enrollPatient(db, repos, { patientId, programId: 'cpn' }, ctx)
    await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: 'CPN 1', at: '2026-02-01T09:00:00Z' },
      ctx,
    )
    // First pass writes the transition.
    await lostToFollowUpPatients(db, repos, new Set(), '2026-04-10T09:00:00Z', ctx)
    // Second pass is read-only (clerk).
    const rows = await lostToFollowUpPatients(db, repos, new Set(), '2026-04-20T09:00:00Z')
    expect(rows.map((r) => r.patientId)).toEqual([patientId])
  })

  it('excludes deceased / inactive patients', async () => {
    await enrollPatient(db, repos, { patientId, programId: 'cpn' }, ctx)
    await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN1', typeLabel: 'CPN 1', at: '2026-02-01T09:00:00Z' },
      ctx,
    )
    await lostToFollowUpPatients(db, repos, new Set(), '2026-04-10T09:00:00Z', ctx)
    expect(
      await lostToFollowUpPatients(db, repos, new Set([patientId]), '2026-04-20T09:00:00Z'),
    ).toEqual([])
  })
})

describe('overdueImmunizationRecalls — EPI children on Accueil', () => {
  it('lists a child with an overdue dose and skips adults', async () => {
    const child = await repos.patients.create(
      {
        family: 'Keita',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '2025-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    // Adult patient from beforeEach (born 1990) must not appear.
    const rows = await overdueImmunizationRecalls(
      db,
      repos,
      [child, await repos.patients.get(patientId)].filter((p): p is NonNullable<typeof p> => p != null),
      '2026-03-01',
      new Set(),
    )
    expect(rows.some((r) => r.patientId === child.id)).toBe(true)
    expect(rows.some((r) => r.patientId === patientId)).toBe(false)
  })

  it('drops a child once the overdue doses are given', async () => {
    const child = await repos.patients.create(
      {
        family: 'Traore',
        given: ['Awa'],
        gender: 'female',
        birthDate: '2026-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    // At birth day nothing is overdue; a week later BCG/HepB/VPO are overdue if missing.
    const before = await overdueImmunizationRecalls(db, repos, [child], '2026-01-01', new Set())
    expect(before.filter((r) => r.patientId === child.id)).toEqual([])

    const after = await overdueImmunizationRecalls(db, repos, [child], '2026-01-15', new Set())
    expect(after.some((r) => r.patientId === child.id)).toBe(true)

    await recordImmunization(
      db,
      repos,
      { patientId: child.id, vaccineCode: 'VAC-BCG', doseNumber: 1 },
      ctx,
    )
    await recordImmunization(
      db,
      repos,
      { patientId: child.id, vaccineCode: 'VAC-HEPB-NAISS', doseNumber: 1 },
      ctx,
    )
    await recordImmunization(
      db,
      repos,
      { patientId: child.id, vaccineCode: 'VAC-VPO', doseNumber: 1 },
      ctx,
    )
    const settled = await overdueImmunizationRecalls(db, repos, [child], '2026-01-15', new Set())
    expect(settled.filter((r) => r.patientId === child.id)).toEqual([])
  })

  it('worklistBadgeCount sums every open follow-up bucket', () => {
    expect(
      worklistBadgeCount({
        overdue: 2,
        toConfirm: 1,
        unpaid: 0,
        lost: 3,
        immunization: 1,
      }),
    ).toBe(7)
    expect(
      worklistBadgeCount({
        overdue: 0,
        toConfirm: 0,
        unpaid: 0,
        lost: 0,
        immunization: 0,
      }),
    ).toBe(0)
  })

  it('worklistCounts matches overdueAppointments for the same inputs', async () => {
    await createAppointment(db, repos, { patientId, programId: 'vitals', scheduledStart: PAST }, ctx)
    const counts = await worklistCounts(db, repos, {
      agenda: true,
      billing: false,
      clinicalRead: false,
      excludePatientIds: new Set(),
      patients: [],
      nowIso: NOW,
      today: NOW.slice(0, 10),
    })
    expect(counts.overdue).toBe(1)
    expect(worklistBadgeCount(counts)).toBe(1)
  })

  it('calls nobody back about a visit booked on a record merged into one that is followed no more', async () => {
    const kept = await repos.patients.create(
      {
        family: 'Diarra',
        given: ['Seydou'],
        gender: 'male',
        birthDate: '1950-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    await createAppointment(db, repos, { patientId, programId: 'vitals', scheduledStart: PAST }, ctx)
    await mergePatients(db, repos, kept.id, patientId, ctx)
    const counts = await worklistCounts(db, repos, {
      agenda: true,
      billing: false,
      clinicalRead: false,
      excludePatientIds: new Set([kept.id]),
      patients: [],
      nowIso: NOW,
      today: NOW.slice(0, 10),
    })
    expect(counts.overdue).toBe(0)
  })
})
