/**
 * Fills operational surfaces the clinical seed left empty so `pnpm demo` can exercise each path.
 * Idempotent; runs after showcase + exhaustive.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import type { Patient, User } from '@kenelafia/domain/entities'
import { DEMO_MARKER } from '@kenelafia/domain/demoData'
import { addCalendarDays, todayLocalIso, nowLocalDateTimeIso } from '@/core/clock'
import { listActiveLabors } from '@/repo/deliveries'
import { recordPartogramEntry, listPartogramObservations } from '@/repo/partogram'
import { addToWaitlist, listWaitingEntries } from '@/repo/waitlist'
import { createReportDraft } from '@/repo/reports'
import { createInvoice, closeCashDay, prepareCashClosing, listPatientInvoices } from '@/repo/billing'
import { listActivePrescriptions, prescribe, revisePrescription } from '@/repo/prescriptions'
import { cancelUnavailability, declareUnavailability } from '@/repo/practitionerUnavailability'
import { listActiveEnrollmentsByProgram, recordTransition } from '@/repo/programs'
import {
  appointmentsToConfirm,
  lostToFollowUpPatients,
  overdueAppointments,
  WORKLIST_CONFIRM_HORIZON_DAYS,
} from '@/repo/worklist'
import { createAppointment } from '@/repo/appointments'
import { createStockItem, listStockItems, receiveStock } from '@/repo/pharmacy'
import { PARTOGRAM_CONCEPT_CODES } from '@/clinical/partogramContent'
import { nowIso } from '@/core/clock'
import { demoMay } from './demoPermission'

export interface ExerciseSurfaceCounts {
  partogramMoments: number
  waitlistEntries: number
  reportDrafts: number
  unpaidInvoices: number
  cashClosings: number
  revisedPrescriptions: number
  unavailabilities: number
  lostToFollowUp: number
  overdueAppointments: number
  appointmentsToConfirm: number
  nearExpiryLots: number
  lowStockItems: number
  fefoSecondLots: number
  openPrescriptions: number
  followUpAppointments: number
}

const EMPTY: ExerciseSurfaceCounts = {
  partogramMoments: 0,
  waitlistEntries: 0,
  reportDrafts: 0,
  unpaidInvoices: 0,
  cashClosings: 0,
  revisedPrescriptions: 0,
  unavailabilities: 0,
  lostToFollowUp: 0,
  overdueAppointments: 0,
  appointmentsToConfirm: 0,
  nearExpiryLots: 0,
  lowStockItems: 0,
  fefoSecondLots: 0,
  openPrescriptions: 0,
  followUpAppointments: 0,
}

/** Idempotency markers for surfaces that would otherwise create rows every seed. */
const NEAR_EXPIRY_LABEL = 'Ibuprofène 400 mg (lot proche)'
const LOW_STOCK_LABEL = 'Sérum physiologique (stock bas)'
const FEFO_SECOND_BATCH = 'PARA-FEFO-SOON'
const OVERDUE_REASON = 'Consultation de suivi — à marquer absent depuis Accueil'
const CONFIRM_REASON = 'Consultation à confirmer — horizon Accueil'
const FOLLOW_UP_REASON = 'Contrôle post-consultation'
const OPEN_RX_NOTE = 'Ordonnance ouverte — file pharmacie, rien délivré'

async function demoPatients(repos: Repositories): Promise<Patient[]> {
  return (await repos.patients.listActive()).filter((p) => p.adminNotes === DEMO_MARKER)
}

async function demoUsers(repos: Repositories): Promise<User[]> {
  return repos.users.listActive()
}

async function seedPartogram(db: KenelafiaDB, repos: Repositories, ctx: WriteContext): Promise<number> {
  const labors = await listActiveLabors(db, repos)
  let moments = 0
  for (const labor of labors) {
    const existing = await listPartogramObservations(db, repos, labor)
    if (existing.length >= 2) continue
    const base = labor.laborOnsetAt ?? nowLocalDateTimeIso()
    const t1 =
      typeof base === 'string' && base.length >= 16 ? `${base.slice(0, 16)}:00` : nowLocalDateTimeIso()
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: t1,
        values: [
          { conceptCode: 'dilatation-cervicale', value: 4 },
          { conceptCode: 'rythme-cardiaque-foetal', value: 138 },
          { conceptCode: 'liquide-amniotique', value: 'CLAIR' },
        ],
      },
      ctx,
    )
    moments++
    const day = t1.slice(0, 10)
    const t2 = `${day}T07:30:00`
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: t2 === t1 ? `${day}T08:00:00` : t2,
        values: [
          { conceptCode: 'dilatation-cervicale', value: 5 },
          { conceptCode: 'contractions-frequence', value: 3 },
          { conceptCode: 'descente-presentation', value: 3 },
        ],
      },
      ctx,
    )
    moments++
  }
  for (const code of ['dilatation-cervicale', 'rythme-cardiaque-foetal'] as const) {
    if (!PARTOGRAM_CONCEPT_CODES.includes(code)) {
      throw new Error(`demo partogram wrote unknown concept ${code}`)
    }
  }
  return moments
}

async function seedWaitlist(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
  users: User[],
): Promise<number> {
  const waiting = await listWaitingEntries(db, repos)
  if (waiting.length >= 3) return 0
  const midwife = users.find((u) => u.role === 'Midwife')
  const physician = users.find((u) => u.role === 'Physician')
  const picks = patients.filter((p) => p.gender === 'female').slice(0, 4)
  let n = 0
  const specs: {
    patient: Patient | undefined
    programId: string
    practitionerId?: string
    appointmentType?: string
    note?: string
  }[] = [
    {
      patient: picks[0],
      programId: 'cpn',
      practitionerId: midwife?.id,
      appointmentType: 'follow-up',
      note: 'Liste d’attente — préfère la sage-femme',
    },
    {
      patient: picks[1],
      programId: 'general-medicine',
      practitionerId: physician?.id,
      appointmentType: 'follow-up',
    },
    {
      patient: picks[2],
      programId: 'general-medicine',
      appointmentType: 'consultation',
      note: 'Sans praticien préféré',
    },
  ]
  for (const s of specs) {
    if (!s.patient) continue
    if (waiting.some((w) => w.patientId === s.patient!.id)) continue
    await addToWaitlist(
      db,
      repos,
      {
        patientId: s.patient.id,
        programId: s.programId,
        practitionerId: s.practitionerId,
        appointmentType: s.appointmentType,
        note: s.note,
        desiredFrom: todayLocalIso(),
      },
      ctx,
    )
    n++
  }
  return n
}

async function seedReportDrafts(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
): Promise<number> {
  const drafts = (await repos.reports.listActive()).filter((r) => r.status === 'draft')
  if (drafts.length >= 3) return 0
  const ids = new Set(patients.map((p) => p.id))
  const finished = (await repos.encounters.listActive())
    .filter((e) => e.status === 'finished' && ids.has(e.patientId))
    .sort((a, b) => (a.periodStart < b.periodStart ? 1 : -1))
  const alreadyReported = new Set(
    (await repos.reports.listActive()).map((r) => r.encounterId).filter(Boolean),
  )
  let n = 0
  for (const enc of finished) {
    if (n >= 3) break
    if (alreadyReported.has(enc.id)) continue
    await createReportDraft(
      db,
      repos,
      {
        patientId: enc.patientId,
        encounterId: enc.id,
        narrative: 'Brouillon — à finaliser depuis la file Comptes-rendus (pas encore signé).',
      },
      ctx,
    )
    n++
  }
  return n
}

async function seedUnpaidInvoice(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
): Promise<number> {
  if (!demoMay(ctx, 'billing:manage')) return 0
  const hero =
    patients.find((p) => p.family === 'Traoré') ??
    patients.find((p) => p.family === 'Touré') ??
    patients[0]
  if (!hero) return 0
  const invoices = await listPatientInvoices(db, repos, hero.id)
  const payments = await repos.payments.listActive()
  const paidIds = new Set(payments.map((p) => p.invoiceId))
  if (invoices.some((i) => i.status === 'issued' && !paidIds.has(i.id))) return 0
  await createInvoice(
    db,
    repos,
    {
      patientId: hero.id,
      notes: 'Facture impayée — aucun encaissement',
      lines: [
        {
          tariffCode: 'CONSULT-GEN',
          label: 'Consultation (impayée)',
          category: 'consultation',
          quantity: 1,
          unitPriceXof: 2500,
        },
      ],
    },
    ctx,
  )
  return 1
}

async function seedCashClosing(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  if (!demoMay(ctx, 'billing:manage')) return 0
  const yesterday = addCalendarDays(todayLocalIso(), -1)
  const draft = await prepareCashClosing(db, repos, yesterday)
  if (draft.existing) return 0
  // Intentional variance so Clôture UI path is visible (matched counts hide it).
  const counts = draft.expected.map(({ method, expectedXof }, i) => ({
    method,
    countedXof: Math.max(0, expectedXof) + (i === 0 ? 500 : 0),
  }))
  await closeCashDay(
    db,
    repos,
    {
      businessDate: yesterday,
      counts,
      varianceReason: 'Écart — monnaies mal rangées en fin de journée',
      notes: 'Clôture (veille)',
    },
    ctx,
  )
  return 1
}

async function seedRevisedPrescription(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  const active = await listActivePrescriptions(db, repos)
  if (active.some((p) => p.supersedes != null)) return 0
  const head = active[0]
  if (!head || !head.lines?.length) return 0
  await revisePrescription(
    db,
    repos,
    head.id,
    {
      patientId: head.patientId,
      encounterId: head.encounterId,
      lines: head.lines.map((l) => ({
        code: l.code,
        label: l.label,
        dci: l.dci,
        form: l.form,
        strength: l.strength,
        dosage: `${l.dosage} (révision)`,
        route: l.route,
        frequency: l.frequency,
        durationDays: l.durationDays,
        quantity: l.quantity,
        asNeeded: l.asNeeded,
        instructions: l.instructions,
      })),
      notes: 'Révision — chaîne supersedes visible sur le tableau',
    },
    ctx,
  )
  return 1
}

const DEMO_LEAVE_NOTE = 'Congé — matin bloqué'

async function seedUnavailability(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  users: User[],
): Promise<number> {
  // Reload keeps unavailability rows — drop prior demo leave, then re-declare far out.
  const existing = await repos.practitionerUnavailabilities.listActive()
  for (const u of existing) {
    if (u.note === DEMO_LEAVE_NOTE) {
      await cancelUnavailability(db, repos, u.id, ctx, 'Demo leave refreshed')
    }
  }
  const physician = users.find((u) => u.role === 'Physician')
  const day = addCalendarDays(todayLocalIso(), 45)
  await declareUnavailability(
    db,
    repos,
    {
      practitionerId: physician?.id ?? ctx.userId,
      start: `${day}T08:00:00`,
      end: `${day}T12:00:00`,
      reason: 'leave',
      note: DEMO_LEAVE_NOTE,
    },
    ctx,
  )
  return 1
}

async function seedLostToFollowUp(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  const at = nowIso()
  const already = await lostToFollowUpPatients(db, repos, new Set(), at)
  if (already.length > 0) return 0
  // Every woman of the demo was seen too recently for the inactivity rule: a clinician says it of
  // two of them today. Not of one in labour here, who is anything but lost.
  const inLabour = new Set((await listActiveLabors(db, repos)).map((delivery) => delivery.patientId))
  const absent = (await listActiveEnrollmentsByProgram(db, repos, 'cpn'))
    .filter((enrollment) => !inLabour.has(enrollment.patientId))
    .slice(0, 2)
  for (const enrollment of absent) {
    await recordTransition(
      db,
      repos,
      {
        enrollmentId: enrollment.id,
        workflowCode: 'suivi',
        stateCode: 'perdue-de-vue',
        effectiveAt: at,
      },
      ctx,
    )
  }
  return absent.length
}

/** Past still-booked slots — exhaustive only books the future, so overdue Accueil stays empty without these. */
async function seedOverdueAppointments(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
): Promise<number> {
  if (!demoMay(ctx, 'appointment:write')) return 0
  const now = nowIso()
  const existing = await overdueAppointments(db, now, new Set())
  if (existing.length >= 3) return 0
  const picks = patients.filter((p) => p.gender === 'female').slice(0, 4)
  let n = 0
  for (let i = 0; i < picks.length && n < 3; i++) {
    const p = picks[i]
    if (existing.some((a) => a.patientId === p.id && a.reason === OVERDUE_REASON)) continue
    await createAppointment(
      db,
      repos,
      {
        patientId: p.id,
        programId: 'general-medicine',
        scheduledStart: `${addCalendarDays(todayLocalIso(), -(2 + i))}T09:00:00`,
        appointmentType: 'consultation',
        reason: OVERDUE_REASON,
      },
      ctx,
    )
    n++
  }
  return n
}

async function seedAppointmentsToConfirm(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
): Promise<number> {
  if (!demoMay(ctx, 'appointment:write')) return 0
  const now = nowIso()
  const horizon = new Date(now)
  horizon.setDate(horizon.getDate() + WORKLIST_CONFIRM_HORIZON_DAYS)
  const existing = await appointmentsToConfirm(db, now, horizon.toISOString(), new Set())
  if (existing.length >= 3) return 0
  const picks = patients.slice(0, 4)
  let n = 0
  for (let i = 0; i < picks.length && n < 3; i++) {
    const p = picks[i]
    if (existing.some((a) => a.patientId === p.id && a.reason === CONFIRM_REASON)) continue
    await createAppointment(
      db,
      repos,
      {
        patientId: p.id,
        programId: 'general-medicine',
        scheduledStart: `${addCalendarDays(todayLocalIso(), 1)}T${String(10 + i).padStart(2, '0')}:00:00`,
        appointmentType: 'consultation',
        reason: CONFIRM_REASON,
      },
      ctx,
    )
    n++
  }
  return n
}

async function seedFollowUpAppointments(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
  users: User[],
): Promise<number> {
  if (!demoMay(ctx, 'appointment:write')) return 0
  const appts = await repos.appointments.listActive()
  if (appts.filter((a) => a.appointmentType === 'follow-up' && a.status === 'booked').length >= 2) {
    return 0
  }
  const physician = users.find((u) => u.role === 'Physician')
  const midwife = users.find((u) => u.role === 'Midwife')
  const specs = [
    {
      patient: patients.find((p) => p.family === 'Konaté') ?? patients[0],
      programId: 'cpn',
      practitionerId: midwife?.id,
      day: 7,
    },
    {
      patient: patients.find((p) => p.family === 'Camara') ?? patients[1],
      programId: 'general-medicine',
      practitionerId: physician?.id,
      day: 14,
    },
  ]
  let n = 0
  for (const s of specs) {
    if (!s.patient) continue
    if (
      appts.some(
        (a) =>
          a.patientId === s.patient.id &&
          a.appointmentType === 'follow-up' &&
          a.reason === FOLLOW_UP_REASON,
      )
    ) {
      continue
    }
    await createAppointment(
      db,
      repos,
      {
        patientId: s.patient.id,
        programId: s.programId,
        scheduledStart: `${addCalendarDays(todayLocalIso(), s.day)}T11:00:00`,
        appointmentType: 'follow-up',
        practitionerId: s.practitionerId,
        reason: FOLLOW_UP_REASON,
      },
      ctx,
    )
    n++
  }
  return n
}

/** Near-expiry lot — distinct from the expired alert exhaustive already seeds. */
async function seedNearExpiryLot(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  if (!demoMay(ctx, 'pharmacy:write')) return 0
  const shelf = await listStockItems(db, repos)
  if (shelf.some((s) => s.label === NEAR_EXPIRY_LABEL)) return 0
  await createStockItem(
    db,
    repos,
    {
      label: NEAR_EXPIRY_LABEL,
      unit: 'comprimé',
      quantityOnHand: 80,
      batchNumber: 'IBU-SOON-DEMO',
      // Relative date keeps the "proche" window open every day.
      expiryDate: addCalendarDays(todayLocalIso(), 25),
    },
    ctx,
  )
  return 1
}

async function seedLowStockItem(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  if (!demoMay(ctx, 'pharmacy:write')) return 0
  const shelf = await listStockItems(db, repos)
  if (shelf.some((s) => s.label === LOW_STOCK_LABEL)) return 0
  await createStockItem(
    db,
    repos,
    {
      label: LOW_STOCK_LABEL,
      unit: 'flacon',
      quantityOnHand: 3,
      reorderThreshold: 10,
      batchNumber: 'SERUM-LOW-DEMO',
      expiryDate: addCalendarDays(todayLocalIso(), 180),
    },
    ctx,
  )
  return 1
}

/** Second earlier-dated paracetamol lot so FEFO has two lots to order. */
async function seedFefoSecondLot(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  if (!demoMay(ctx, 'pharmacy:write')) return 0
  const shelf = await listStockItems(db, repos)
  const para = shelf.find((s) => s.label === 'Paracétamol 500 mg')
  if (!para) return 0
  const movements = await repos.stockMovements.listActive()
  if (movements.some((m) => m.stockItemId === para.id && m.batchNumber === FEFO_SECOND_BATCH)) {
    return 0
  }
  await receiveStock(db, repos, para.id, 120, ctx, {
    batchNumber: FEFO_SECOND_BATCH,
    expiryDate: addCalendarDays(todayLocalIso(), 40),
    reason: 'Réapprovisionnement FEFO',
  })
  return 1
}

async function seedOpenPrescription(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patients: Patient[],
): Promise<number> {
  if (!demoMay(ctx, 'prescription:write')) return 0
  const active = await listActivePrescriptions(db, repos)
  const open = active.filter(
    (p) => p.notes === OPEN_RX_NOTE || p.lines.every((l) => (l.dispensedQuantity ?? 0) === 0),
  )
  if (open.length >= 2) return 0
  const hero =
    patients.find((p) => p.family === 'Touré') ??
    patients.find((p) => p.family === 'Camara') ??
    patients[0]
  if (!hero) return 0
  if (active.some((p) => p.patientId === hero.id && p.notes === OPEN_RX_NOTE)) return 0
  await prescribe(
    db,
    repos,
    {
      patientId: hero.id,
      prescribedAt: nowLocalDateTimeIso(),
      notes: OPEN_RX_NOTE,
      lines: [
        {
          code: 'PARA-500',
          label: 'Paracétamol 500 mg',
          dci: 'Paracétamol',
          dosage: '1 cp × 3 / j × 3 j',
          quantity: 9,
        },
      ],
    },
    ctx,
  )
  return 1
}

export async function seedDemoExerciseSurfaces(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<ExerciseSurfaceCounts> {
  const counts = { ...EMPTY }
  const patients = await demoPatients(repos)
  const users = await demoUsers(repos)

  counts.partogramMoments = await seedPartogram(db, repos, ctx)
  counts.waitlistEntries = await seedWaitlist(db, repos, ctx, patients, users)
  counts.reportDrafts = await seedReportDrafts(db, repos, ctx, patients)
  counts.unpaidInvoices = await seedUnpaidInvoice(db, repos, ctx, patients)
  counts.cashClosings = await seedCashClosing(db, repos, ctx)
  counts.revisedPrescriptions = await seedRevisedPrescription(db, repos, ctx)
  counts.unavailabilities = await seedUnavailability(db, repos, ctx, users)
  counts.lostToFollowUp = await seedLostToFollowUp(db, repos, ctx)
  counts.overdueAppointments = await seedOverdueAppointments(db, repos, ctx, patients)
  counts.appointmentsToConfirm = await seedAppointmentsToConfirm(db, repos, ctx, patients)
  counts.followUpAppointments = await seedFollowUpAppointments(db, repos, ctx, patients, users)
  counts.nearExpiryLots = await seedNearExpiryLot(db, repos, ctx)
  counts.lowStockItems = await seedLowStockItem(db, repos, ctx)
  counts.fefoSecondLots = await seedFefoSecondLot(db, repos, ctx)
  counts.openPrescriptions = await seedOpenPrescription(db, repos, ctx, patients)

  return counts
}
