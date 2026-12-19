import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Appointment, Immunization, Invoice, Patient } from '@kenelafia/domain/entities'
import { invoiceBalanceXof, settlementStatus, type SettlementStatus } from '@kenelafia/domain/billing'
import { overdueImmunizations, type ImmunizationDue } from '@kenelafia/domain/immunization'
import { listPaymentsForInvoices } from './billing'
import {
  lastVisitOf,
  listActiveEnrollmentsByProgram,
  readCurrentStates,
  sweepInactivePathways,
} from './programs'
import { listPatientImmunizations } from './immunizations'
import { getProgram } from '@/clinical/catalog'
import { hideContactedRecalls, recentlyContactedKeys } from './contactAttempt'
import { withAbsorbedIds } from './patients'

/**
 * Worklist "Follow-ups & reminders" — aggregated offline queries for reception.
 *
 * No SMS/patient notification: that would require a server, §7 stop point. Surfaces what needs
 * follow-up: past unhonored appointments, imminent appointments to confirm, unpaid invoices, ANC
 * women lost to follow-up, and children with overdue EPI doses.
 *
 * Appointments go through the clinical repository; sealed invoices/payments hydrate via `repos`.
 * `del=0` filters tombstones on the index side.
 */

/**
 * Past appointments still "to honor" (`booked`/`checked-in`), not cancelled, whose time has
 * already passed → candidates for follow-up or "mark no-show". Oldest first.
 *
 * `excludePatientIds` is required, not defaulted: an omitted filter would silently chase deceased
 * and inactive patients. Pass `PatientIndex.remindersExcludedIds()` (deceased ∪ inactive), or an
 * explicit empty set to mean "no exclusion".
 */
export async function overdueAppointments(
  db: KenelafiaDB,
  nowIso: string,
  excludePatientIds: ReadonlySet<string>,
): Promise<Appointment[]> {
  // `scheduledStart` is a local wall clock: compare it to one, never to the UTC instant.
  const now = localWallClockOf(nowIso)
  const today = now.slice(0, 10)
  const rows = await db.appointments.where('del').equals(0).toArray()
  return rows
    .filter(
      (a) =>
        // A patient checked in today is in the waiting room, not someone to call back; one left
        // checked in on an earlier day was never seen.
        (a.status === 'booked' ||
          (a.status === 'checked-in' && a.scheduledStart.slice(0, 10) < today)) &&
        a.scheduledStart < now &&
        !excludePatientIds.has(a.patientId),
    )
    .sort((a, b) =>
      a.scheduledStart < b.scheduledStart ? -1 : a.scheduledStart > b.scheduledStart ? 1 : 0,
    )
}

/** An instant as the local wall clock (`YYYY-MM-DDTHH:MM:SS`) appointments are scheduled in. */
function localWallClockOf(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  )
}

/**
 * Upcoming "booked" appointments in window `[fromIso, toIso)`, to confirm with the patient
 * (next-day reminder, etc.). Excludes already checked-in/honored/cancelled. Soonest first.
 *
 * `excludePatientIds` drops reminders for deceased or inactive patients; it's a read-time filter,
 * not a mutation, so reversing the death/inactive mark brings the reminders straight back.
 * Required, like `overdueAppointments`. Billing (`outstandingInvoices`) is deliberately not
 * filtered — a debt outlives the patient and may be settled by the family.
 */
export async function appointmentsToConfirm(
  db: KenelafiaDB,
  fromIso: string,
  toIso: string,
  excludePatientIds: ReadonlySet<string>,
): Promise<Appointment[]> {
  const rows = await db.appointments
    .where('[del+scheduledStart]')
    .between([0, fromIso], [0, toIso], true, false)
    .toArray()
  return rows
    .filter((a) => a.status === 'booked' && !excludePatientIds.has(a.patientId))
    .sort((a, b) =>
      a.scheduledStart < b.scheduledStart ? -1 : a.scheduledStart > b.scheduledStart ? 1 : 0,
    )
}

/** An invoice with remaining balance due, plus its derived settlement status. */
export interface OutstandingInvoice {
  invoice: Invoice
  balanceXof: number
  status: SettlementStatus
}

/**
 * Issued invoices (not void) with strictly positive balance (unpaid or partial). Settlement is
 * never stored: it is derived from the cash register (SSOT). Largest remaining balance first.
 */
export async function outstandingInvoices(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<OutstandingInvoice[]> {
  // `status` is a clearKey and `[del+status]` is indexed, so the filter belongs in the query:
  // decrypting every invoice and payment at the site to find a few unpaid ones would be a heavy
  // main-thread cost, repeated on every home-screen load and sync.
  const issuedRows = await db.invoices.where('[del+status]').equals([0, 'issued']).toArray()
  const issued = await repos.invoices.hydrateRows(issuedRows)
  const byInvoice = await listPaymentsForInvoices(
    db,
    repos,
    issued.map((i) => i.id),
  )
  const out: OutstandingInvoice[] = []
  for (const invoice of issued) {
    const invoicePayments = byInvoice.get(invoice.id) ?? []
    const balanceXof = invoiceBalanceXof(invoice.lines, invoicePayments)
    if (balanceXof > 0) {
      out.push({
        invoice,
        balanceXof,
        status: settlementStatus(invoice.lines, invoicePayments),
      })
    }
  }
  return out.sort((a, b) => b.balanceXof - a.balanceXof)
}

/** One woman (or programme patient) currently in a lost-to-follow-up pathway state. */
export interface LostToFollowUpRow {
  patientId: string
  enrollmentId: string
  programId: string
  programLabel: string
  /** When the pathway entered `perdue-de-vue` (enrolment day if somehow initial — should not happen). */
  since: string
  /**
   * Her last visit of any kind, the day the inactivity rule counts from. `since` is only the day
   * a workstation noticed, which reads as « lost since this morning » on the desk.
   */
  lastVisitAt?: string
}

/**
 * ANC (and future programme) patients whose `suivi` workflow stands at `perdue-de-vue`.
 *
 * When `writeCtx` is provided, runs {@link sweepInactivePathways} first so the inactivity rule
 * fires on Accueil load. Without write permission the function still returns women already
 * flagged — a clerk must see them even if they cannot write the transition. Deceased / inactive
 * patients are excluded the same way as appointment reminders.
 */
export async function lostToFollowUpPatients(
  db: KenelafiaDB,
  repos: Repositories,
  excludePatientIds: ReadonlySet<string>,
  at: string,
  writeCtx?: WriteContext,
): Promise<LostToFollowUpRow[]> {
  // CPN is the only programme that declares `perdue-de-vue` today. Index by programme so Accueil
  // does not decrypt every enrolment just to discard vitals / general-medicine.
  const enrollments = await listActiveEnrollmentsByProgram(db, repos, 'cpn')
  const patientIds = [...new Set(enrollments.map((e) => e.patientId))].filter(
    (id) => !excludePatientIds.has(id),
  )

  if (writeCtx) {
    for (const patientId of patientIds) {
      await sweepInactivePathways(db, repos, patientId, at, writeCtx)
    }
  }

  const out: LostToFollowUpRow[] = []
  for (const enrollment of enrollments) {
    if (excludePatientIds.has(enrollment.patientId)) continue
    // After a sweep, re-read so Accueil matches the pathway column (transitions may have landed).
    const states = await readCurrentStates(db, repos, enrollment)
    const lost = states.find((s) => s.workflowCode === 'suivi' && s.stateCode === 'perdue-de-vue')
    if (!lost) continue
    const program = getProgram(enrollment.programId)
    out.push({
      patientId: enrollment.patientId,
      enrollmentId: enrollment.id,
      programId: enrollment.programId,
      programLabel: program?.frLabel ?? enrollment.programId,
      since: lost.since,
      lastVisitAt: await lastVisitOf(db, repos, enrollment.patientId),
    })
  }
  // Longest without a visit first: the one to call before the others.
  const key = (r: LostToFollowUpRow) => r.lastVisitAt ?? ''
  return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

/** One child with at least one overdue EPI dose — Accueil recall line. */
export interface OverdueImmunizationRow {
  patientId: string
  /** Oldest overdue dose (drives sort and the subtitle). */
  oldest: ImmunizationDue
  overdueCount: number
}

/**
 * Upper age bound for the Accueil EPI recall scan, in days past birth.
 *
 * The draft child schedule ends at 15 months (450 days); a short catch-up window past that lets a
 * late second RR still surface, without walking every adult on the register. Schedule itself is
 * draft (§7) — this bound is operational, not clinical advice.
 */
const EPI_RECALL_MAX_AGE_DAYS = 730

/**
 * Children on the active register with at least one overdue draft-schedule dose.
 *
 * Patients come from the in-memory index (already decrypted at unlock). Immunisation history is
 * hydrated per child — bounded by {@link EPI_RECALL_MAX_AGE_DAYS}, not a full-site decrypt.
 * `asOf` is 'YYYY-MM-DD' (workstation calendar day).
 */
export async function overdueImmunizationRecalls(
  db: KenelafiaDB,
  repos: Repositories,
  patients: readonly Patient[],
  asOf: string,
  excludePatientIds: ReadonlySet<string>,
): Promise<OverdueImmunizationRow[]> {
  const asOfMs = Date.parse(`${asOf}T00:00:00.000Z`)
  const out: OverdueImmunizationRow[] = []
  for (const patient of patients) {
    if (excludePatientIds.has(patient.id)) continue
    if (!patient.birthDate) continue
    const birthMs = Date.parse(`${patient.birthDate}T00:00:00.000Z`)
    if (!Number.isFinite(birthMs) || !Number.isFinite(asOfMs)) continue
    const ageDays = Math.floor((asOfMs - birthMs) / 86_400_000)
    if (ageDays < 0 || ageDays > EPI_RECALL_MAX_AGE_DAYS) continue

    const given: Immunization[] = await listPatientImmunizations(db, repos, patient.id)
    const overdue = overdueImmunizations(patient.birthDate, given, asOf)
    if (overdue.length === 0) continue
    out.push({
      patientId: patient.id,
      oldest: overdue[0],
      overdueCount: overdue.length,
    })
  }
  return out.sort((a, b) =>
    a.oldest.dueDate < b.oldest.dueDate ? -1 : a.oldest.dueDate > b.oldest.dueDate ? 1 : 0,
  )
}

/** Days ahead the home worklist scans for appointments to confirm with the patient. */
export const WORKLIST_CONFIRM_HORIZON_DAYS = 3
/** How long a recorded contact attempt hides a recall line on Accueil. */
const WORKLIST_CONTACT_HIDE_DAYS = 7

export interface WorklistData {
  overdue: Appointment[]
  toConfirm: Appointment[]
  unpaid: OutstandingInvoice[]
  lost: LostToFollowUpRow[]
  epi: OverdueImmunizationRow[]
  contacted: Set<string>
}

/** Inputs shared by the home worklist panel and the nav badge — same gates, same hide window. */
export interface WorklistQueryInput {
  agenda: boolean
  billing: boolean
  clinicalRead: boolean
  /** When set, runs the inactivity sweep before reading lost-to-follow-up rows. */
  sweepCtx?: WriteContext
  excludePatientIds: ReadonlySet<string>
  patients: readonly Patient[]
  nowIso: string
  /** Local calendar day (`YYYY-MM-DD`) for immunisation recall due dates. */
  today: string
}

/** Loads every home follow-up bucket in one pass — the panel and the badge both call this. */
export async function loadWorklistData(
  db: KenelafiaDB,
  repos: Repositories,
  input: WorklistQueryInput,
): Promise<WorklistData> {
  const { agenda, billing, clinicalRead, sweepCtx, patients, nowIso, today } = input
  // A visit booked on a record merged since still names it: nobody calls that person either.
  const excludePatientIds = await withAbsorbedIds(db, input.excludePatientIds)
  const horizon = new Date(nowIso)
  horizon.setDate(horizon.getDate() + WORKLIST_CONFIRM_HORIZON_DAYS)

  const [ov, tc, up, lost, epi] = await Promise.all([
    agenda ? overdueAppointments(db, nowIso, excludePatientIds) : Promise.resolve([]),
    agenda
      ? appointmentsToConfirm(
          db,
          localWallClockOf(nowIso),
          localWallClockOf(horizon.toISOString()),
          excludePatientIds,
        )
      : Promise.resolve([]),
    billing ? outstandingInvoices(db, repos) : Promise.resolve([]),
    clinicalRead
      ? lostToFollowUpPatients(db, repos, excludePatientIds, nowIso, sweepCtx)
      : Promise.resolve([]),
    clinicalRead
      ? overdueImmunizationRecalls(db, repos, patients, today, excludePatientIds)
      : Promise.resolve([]),
  ])

  const contactHideSince = new Date(nowIso)
  contactHideSince.setDate(contactHideSince.getDate() - WORKLIST_CONTACT_HIDE_DAYS)
  const contacted =
    agenda || lost.length > 0 || epi.length > 0
      ? await recentlyContactedKeys(db, contactHideSince.toISOString())
      : new Set<string>()

  return {
    overdue: hideContactedRecalls(ov, contacted),
    toConfirm: hideContactedRecalls(tc, contacted),
    unpaid: up,
    lost,
    epi,
    contacted,
  }
}

export interface WorklistCounts {
  overdue: number
  toConfirm: number
  unpaid: number
  lost: number
  immunization: number
}

export function worklistBadgeCount(counts: WorklistCounts): number {
  return counts.overdue + counts.toConfirm + counts.unpaid + counts.lost + counts.immunization
}

export async function worklistCounts(
  db: KenelafiaDB,
  repos: Repositories,
  input: WorklistQueryInput,
): Promise<WorklistCounts> {
  const data = await loadWorklistData(db, repos, input)
  return {
    overdue: data.overdue.length,
    toConfirm: data.toConfirm.length,
    unpaid: data.unpaid.length,
    lost: data.lost.length,
    immunization: data.epi.length,
  }
}
