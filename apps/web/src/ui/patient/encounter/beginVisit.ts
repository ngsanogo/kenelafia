import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { encounterTypeLabel, getProgram, programEncounterCode } from '@/clinical/catalog'
import type { VisitScheduleEntry } from '@/clinical/types'
import type { ProgramId } from '@kenelafia/domain/programs'
import { loadSite } from '@/app/runtime'
import { resolveSchedule } from '@/clinical/schedule'
import { todayLocalIso } from '@/core/clock'
import { findOpenEncounter, startEncounter } from '@/repo/clinical'
import { enrollPatient } from '@/repo/programs'

export type BeginVisitInput = {
  patient: Patient
  pregnancy?: Pregnancy
  programId: ProgramId
  /** Visit date (local ISO day). Defaults to today. */
  date?: string
  /** CPN rank code — required when programId is `cpn`. */
  typeCode?: string
}

/**
 * Starts or resumes the visit (and enrols on a longitudinal programme when one exists). Shared by
 * CPN setup and one-step start so "Démarrer" never forks into two write paths.
 * One open visit per patient, clinician, day and programme: resume in place; write nothing.
 */
export async function beginVisit(
  rt: AppRuntime,
  session: Session,
  input: BeginVisitInput,
): Promise<Encounter> {
  const date = input.date ?? todayLocalIso()
  const key = `${session.ctx.siteId}|${session.ctx.userId}|${input.patient.id}|${input.programId}|${date}`
  // Coalesce concurrent starts (double-click / Strict Mode): second call awaits the first.
  const pending = inFlight.get(key)
  if (pending) return pending
  const started = resumeOrStart(rt, session, input, date).finally(() => inFlight.delete(key))
  inFlight.set(key, started)
  return started
}

/** Visits being started on this workstation, by patient, clinician, programme and day. */
const inFlight = new Map<string, Promise<Encounter>>()

async function resumeOrStart(
  rt: AppRuntime,
  session: Session,
  input: BeginVisitInput,
  date: string,
): Promise<Encounter> {
  const program = getProgram(input.programId)
  if (!program) throw new Error(`Unknown program: ${input.programId}`)

  const open = await findOpenEncounter(rt.db, rt.repos, {
    patientId: input.patient.id,
    practitionerId: session.ctx.userId,
    day: date.slice(0, 10),
    programId: input.programId,
  })
  if (open) return open

  const isCpn = input.programId === 'cpn'

  let typeCode: string
  let schedule: VisitScheduleEntry[] = []
  if (isCpn) {
    schedule = resolveSchedule(await loadSite(rt.db))
    const code = input.typeCode || schedule[0]?.code
    if (!code) throw new Error('CPN schedule has no visit ranks')
    typeCode = code
  } else {
    typeCode = programEncounterCode(program)
  }
  const typeLabel = encounterTypeLabel(typeCode, schedule)

  const enc = await startEncounter(
    rt.db,
    rt.repos,
    {
      patientId: input.patient.id,
      pregnancyId: input.pregnancy?.id,
      typeCode,
      typeLabel,
      at: date,
      lmp: input.pregnancy?.lmp,
    },
    session.ctx,
  )

  // Enrol on start for programmes with a workflow so follow-up cannot be missing; `enrollPatient`
  // is idempotent. Skip programmes with no workflow (nothing to follow between visits).
  if (program.workflows?.length) {
    await enrollPatient(
      rt.db,
      rt.repos,
      {
        patientId: input.patient.id,
        programId: program.id,
        subjectId: input.pregnancy?.id,
        enrolledAt: date.slice(0, 10),
      },
      session.ctx,
    )
  }

  return enc
}

/** True when the clinician must pick rank / confirm date before the form opens (CPN only today). */
export function visitNeedsSetup(programId: ProgramId): boolean {
  return programId === 'cpn'
}
