import { describe, expect, it } from 'vitest'
import type { Appointment, AppointmentStatus } from '@kenelafia/domain/entities'
import type { ProgramDef, ProgramId } from '@kenelafia/domain/programs'
import { getProgram } from '@/clinical/catalog'
import { visitToStart } from './visitToStart'

const TODAY = '2026-12-18'

function programs(...ids: ProgramId[]): ProgramDef[] {
  return ids.map((id) => {
    const program = getProgram(id)
    if (!program) throw new Error(`no programme ${id}`)
    return program
  })
}

function appointment(
  id: string,
  programId: ProgramId,
  scheduledStart: string,
  status: AppointmentStatus = 'booked',
  practitionerId = 'dr-other',
): Appointment {
  return { id, programId, scheduledStart, status, practitionerId, patientId: 'p1' } as Appointment
}

const base = {
  today: TODAY,
  appointments: [] as Appointment[],
  programs: programs('cpn', 'vitals', 'general-medicine', 'malaria'),
  hasPregnancy: false,
  userId: 'dr-me',
  role: 'Physician' as const,
}

describe('visitToStart', () => {
  it("opens today's appointment in the programme the desk booked", () => {
    const booked = appointment('a1', 'malaria', `${TODAY}T09:00:00`)
    expect(visitToStart({ ...base, appointments: [booked] })).toEqual({
      kind: 'appointment',
      appointment: booked,
      programId: 'malaria',
    })
  })

  it("prefers the clinician's own appointment, then the earliest", () => {
    const early = appointment('a1', 'vitals', `${TODAY}T08:00:00`)
    const mine = appointment('a2', 'malaria', `${TODAY}T10:00:00`, 'checked-in', 'dr-me')
    const later = appointment('a3', 'general-medicine', `${TODAY}T11:00:00`)
    expect(visitToStart({ ...base, appointments: [later, early, mine] })).toMatchObject({
      appointment: { id: 'a2' },
    })
    expect(visitToStart({ ...base, appointments: [later, early] })).toMatchObject({
      appointment: { id: 'a1' },
    })
  })

  it('leaves aside an appointment of another day, one already seen, and one it cannot start', () => {
    const appointments = [
      appointment('yesterday', 'malaria', '2026-12-17T09:00:00'),
      appointment('seen', 'malaria', `${TODAY}T09:00:00`, 'completed'),
      appointment('absent', 'malaria', `${TODAY}T09:30:00`, 'no-show'),
      appointment('anc', 'cpn', `${TODAY}T10:00:00`),
    ]
    expect(visitToStart({ ...base, appointments })).toEqual({
      kind: 'program',
      programId: 'general-medicine',
    })
  })

  it('opens antenatal care for a midwife only while a pregnancy is in progress', () => {
    expect(visitToStart({ ...base, role: 'Midwife', hasPregnancy: true })).toEqual({
      kind: 'program',
      programId: 'cpn',
    })
    expect(visitToStart({ ...base, role: 'Midwife' })).toEqual({
      kind: 'program',
      programId: 'general-medicine',
    })
  })

  it('opens vital signs for a nurse', () => {
    expect(visitToStart({ ...base, role: 'Nurse' })).toEqual({ kind: 'program', programId: 'vitals' })
  })

  it("opens a child's consultation where the facility offers it to this patient", () => {
    expect(
      visitToStart({ ...base, programs: programs('general-medicine', 'pediatrics', 'vitals') }),
    ).toEqual({ kind: 'program', programId: 'pediatrics' })
  })

  it('opens the only programme there is, and nothing when the choice is open', () => {
    expect(visitToStart({ ...base, programs: programs('malaria') })).toEqual({
      kind: 'program',
      programId: 'malaria',
    })
    expect(visitToStart({ ...base, programs: programs('malaria', 'surgery') })).toBeNull()
    expect(visitToStart({ ...base, programs: programs('cpn') })).toBeNull()
  })
})
