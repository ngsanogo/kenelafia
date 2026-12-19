import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import { listBookablePractitioners } from '@/auth/practitioners'
import { deterministicUuid } from '@/core/ids'
import { addMinutes } from '@kenelafia/api-contract'
import { invoiceGrossXof } from '@kenelafia/domain/billing'
import { finishEncounter, saveObservation, startEncounter } from '@/repo/clinical'
import { createInvoice, listTariffs, recordPayment } from '@/repo/billing'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import type { Appointment, Patient, User } from '@kenelafia/domain/entities'
import { isSeededDemoPatient } from '@kenelafia/domain/demoData'
import { lostToFollowUpPatients } from '@/repo/worklist'
import { encounterTypeLabel } from '@/clinical/catalog'

/**
 * DEMO ONLY — today's clinic for the wall-clock day the demo opens.
 * Slot ids are deterministic (facility + day + slot) so multi-workstation opens write once.
 */

const DAY_PLAN: readonly {
  username: string
  programId: string
  typeCode: string
  morning: { start: string; count: number }
  afternoon?: { start: string; count: number }
  minutes: number
  sees: (p: Patient, age: number) => boolean
}[] = [
  {
    username: 'medecin',
    programId: 'general-medicine',
    typeCode: 'MG',
    morning: { start: '08:00', count: 8 },
    afternoon: { start: '14:30', count: 5 },
    minutes: 20,
    sees: (_p, age) => age >= 16,
  },
  {
    username: 'sagefemme',
    programId: 'cpn',
    typeCode: 'CPN',
    morning: { start: '08:30', count: 6 },
    afternoon: { start: '15:00', count: 3 },
    minutes: 30,
    sees: (p, age) => p.gender === 'female' && age >= 16 && age <= 45,
  },
  {
    username: 'infirmier',
    programId: 'pediatrics',
    typeCode: 'PED',
    morning: { start: '08:15', count: 7 },
    minutes: 15,
    sees: (_p, age) => age < 12,
  },
]

/** Every seventh past visit is a no-show. */
const NO_SHOW_EVERY = 7
/** Every fourth finished visit stays unpaid. */
const UNPAID_EVERY = 4

export interface DemoTodayResult {
  /** Appointments written by this run; 0 when the day was already there. */
  created: number
}

function ageOn(birthDate: string | undefined, day: string): number {
  if (!birthDate) return 30
  const [by, bm, bd] = birthDate.split('-').map(Number)
  const [y, m, d] = day.split('-').map(Number)
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0)
}

function slotsOf(day: string, block: { start: string; count: number }, minutes: number): string[] {
  const first = `${day}T${block.start}:00`
  return Array.from({ length: block.count }, (_, i) => addMinutes(first, i * minutes))
}

/**
 * Write today's clinic if missing. `now` is local wall clock (`YYYY-MM-DDTHH:MM:SS`).
 */
export async function ensureDemoToday(
  rt: AppRuntime,
  session: Session,
  now: string,
): Promise<DemoTodayResult> {
  if (!sessionCan(session, 'appointment:write')) return { created: 0 }
  const ctx = session.ctx
  const day = now.slice(0, 10)
  const canTreat = sessionCan(session, 'clinical:write')
  const canBill = sessionCan(session, 'billing:manage')

  const clinicians = new Map<string, User>(
    (await listBookablePractitioners(rt)).map((u) => [u.username, u]),
  )
  // A woman the practice has lost is on the desk's recall list: booking her today as well would
  // have the same screen say she is expected at nine and that she must be called. The desk applies
  // the inactivity rule as it opens, after this: apply it here first, as the desk would, or a woman
  // who crossed the line overnight, or whose chart came from the server without that pass, is
  // booked and then listed.
  const lost = sessionCan(session, 'clinical:read')
    ? new Set(
        (
          await lostToFollowUpPatients(
            rt.db,
            rt.repos,
            new Set(),
            new Date(now).toISOString(),
            canTreat ? ctx : undefined,
          )
        ).map((r) => r.patientId),
      )
    : new Set<string>()
  const seeded = (await rt.repos.patients.listActive()).filter(
    (p) => isSeededDemoPatient(p.adminNotes) && !lost.has(p.id),
  )
  // Stable order so every workstation assigns the same patient per slot.
  seeded.sort((a, b) => (a.readableId ?? a.id).localeCompare(b.readableId ?? b.id))
  // One record per person. The demo keeps a near-duplicate pair for the register to merge; booking
  // both would list the same woman twice in one morning. A record the register would propose as a
  // duplicate of one already kept is left out of the day.
  const patients: Patient[] = []
  for (const p of seeded) {
    const twins = rt.patientIndex.findDuplicates({
      family: p.family,
      given: p.given,
      birthDate: p.birthDate,
      birthDatePrecision: p.birthDatePrecision,
      gender: p.gender,
      excludeId: p.id,
    })
    if (!twins.some((t) => patients.some((kept) => kept.id === t.patient.id))) patients.push(p)
  }
  const consultation = (await listTariffs(rt.db, rt.repos)).find(
    (t) => t.active && t.category === 'consultation',
  )

  let created = 0
  let finished = 0
  let pastIndex = 0
  for (const plan of DAY_PLAN) {
    const clinician = clinicians.get(plan.username)
    if (!clinician) continue
    const pool = patients.filter((p) => plan.sees(p, ageOn(p.birthDate, day)))
    if (pool.length === 0) continue
    const starts = [
      ...slotsOf(day, plan.morning, plan.minutes),
      ...(plan.afternoon ? slotsOf(day, plan.afternoon, plan.minutes) : []),
    ]
    let waitingAhead = 0
    for (const [index, start] of starts.entries()) {
      const id = await deterministicUuid('demo-today', ctx.siteId, day, plan.username, String(index))
      if (await rt.repos.appointments.get(id)) continue
      const end = addMinutes(start, plan.minutes)
      const patient = pool[index % pool.length]

      // One create in final status — stepwise updates would sync as still-booked mid-day.
      let state: Pick<Appointment, 'status' | 'checkedInAt' | 'encounterId'> = { status: 'booked' }
      let billFor: string | undefined
      if (end <= now) {
        pastIndex++
        if (pastIndex % NO_SHOW_EVERY === 0) {
          state = { status: 'no-show' }
        } else {
          const encounterId = canTreat ? await visit(rt, session, patient, plan, start, end) : undefined
          state = {
            status: 'completed',
            checkedInAt: addMinutes(start, -10),
            ...(encounterId ? { encounterId } : {}),
          }
          billFor = encounterId
        }
      } else if (start <= now) {
        const encounter = canTreat
          ? await startEncounter(
              rt.db,
              rt.repos,
              {
                patientId: patient.id,
                typeCode: plan.typeCode,
                typeLabel: encounterTypeLabel(plan.typeCode),
                at: start,
              },
              ctx,
            )
          : undefined
        state = {
          status: 'checked-in',
          checkedInAt: addMinutes(start, -12),
          ...(encounter ? { encounterId: encounter.id } : {}),
        }
      } else if (waitingAhead < 2 && start <= addMinutes(now, 60)) {
        waitingAhead++
        state = {
          status: 'checked-in',
          checkedInAt: addMinutes(now, waitingAhead === 1 ? -18 : -6),
        }
      }
      await rt.repos.appointments.create(
        {
          id,
          patientId: patient.id,
          programId: plan.programId,
          scheduledStart: start,
          scheduledEnd: end,
          origin: 'desk',
          practitionerId: clinician.id,
          ...state,
        },
        ctx,
      )
      created++

      if (billFor && canBill && consultation) {
        finished++
        const invoice = await createInvoice(
          rt.db,
          rt.repos,
          {
            patientId: patient.id,
            encounterId: billFor,
            lines: [
              {
                tariffCode: consultation.code,
                label: consultation.label,
                category: 'consultation',
                unitPriceXof: consultation.priceXof,
                quantity: 1,
              },
            ],
            coverage: patient.coverage,
          },
          ctx,
        )
        if (finished % UNPAID_EVERY !== 0) {
          const mobile = finished % 3 === 0
          await recordPayment(
            rt.db,
            rt.repos,
            {
              invoiceId: invoice.id,
              method: mobile ? 'mobile-money' : 'cash',
              amountXof: invoiceGrossXof(invoice.lines),
              ...(mobile
                ? {
                    reference: `MM-${day.replaceAll('-', '')}-${finished}`,
                    mobileMoneyOperator: 'orange-money',
                  }
                : {}),
            },
            ctx,
          )
        }
      }
    }
  }
  return { created }
}

async function visit(
  rt: AppRuntime,
  session: Session,
  patient: Patient,
  plan: (typeof DAY_PLAN)[number],
  start: string,
  end: string,
): Promise<string> {
  const ctx = session.ctx
  const pregnancy =
    plan.typeCode === 'CPN' ? await getCurrentPregnancy(rt.db, rt.repos, patient.id) : undefined
  const encounter = await startEncounter(
    rt.db,
    rt.repos,
    {
      patientId: patient.id,
      pregnancyId: pregnancy?.id,
      typeCode: plan.typeCode,
      typeLabel: encounterTypeLabel(plan.typeCode),
      at: start,
      lmp: pregnancy?.lmp,
    },
    ctx,
  )
  const child = plan.typeCode === 'PED'
  const vitals: Record<string, number> = child
    ? { poids: 12.4, temperature: 37.1 }
    : { poids: 64, 'ta-systolique': 124, 'ta-diastolique': 78, temperature: 36.8 }
  for (const [conceptCode, value] of Object.entries(vitals)) {
    await saveObservation(
      rt.db,
      rt.repos,
      {
        encounterId: encounter.id,
        patientId: patient.id,
        pregnancyId: pregnancy?.id,
        conceptCode,
        value,
        effectiveDateTime: start,
      },
      ctx,
    )
  }
  await finishEncounter(rt.db, rt.repos, encounter.id, end, ctx)
  return encounter.id
}
