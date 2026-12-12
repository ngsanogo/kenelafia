// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { RescheduleAppointmentModal, type RescheduleDraft } from './RescheduleAppointmentModal'
import type { SlotConflictView } from './BookAppointmentModal'
import type { Appointment, User, VisitMotive } from '@kenelafia/domain/entities'
import { S } from '@/i18n'

/**
 * What these tests cover: what the SCREEN does when editing an existing appointment. The reschedule
 * RULES (self-exclusion, unavailability hard block, series fail-closed) are proved in pure/integration
 * form in `repo/appointments.test.ts`; here we check the modal PRE-FILLS from the appointment, passes
 * the edited slot through, offers the series toggle only for a series, warns (never blocks) on a clash,
 * and surfaces a thrown hard block inline.
 */

const DR: User = { id: 'user-1', name: 'Dr Traoré', role: 'Physician' } as User
const DR2: User = { id: 'user-2', name: 'Dr Koné', role: 'Physician' } as User

const single = {
  id: 'appt-1',
  kind: 'Appointment',
  patientId: 'p-1',
  programId: 'general-medicine',
  scheduledStart: '2026-09-01T09:00:00',
  scheduledEnd: '2026-09-01T09:30:00',
  status: 'booked',
  practitionerId: 'user-1',
  resourceId: 'box-1',
  appointmentType: 'consultation',
} as unknown as Appointment
const series = { ...single, id: 'appt-2', seriesId: 'series-1' } as Appointment

type SubmitFn = (draft: RescheduleDraft) => Promise<void>
type FindConflictsFn = (
  date: string,
  time: string,
  practitionerId: string,
  durationMinutes: number,
  resourceId: string | undefined,
) => Promise<SlotConflictView[]>

function setup(
  appointment: Appointment,
  opts: { practitioners?: User[]; conflicts?: SlotConflictView[]; onSubmit?: SubmitFn } = {},
) {
  const onSubmit = vi.fn<SubmitFn>(opts.onSubmit ?? (async () => {}))
  const onFindConflicts = vi.fn<FindConflictsFn>(() => Promise.resolve(opts.conflicts ?? []))
  render(
    <RescheduleAppointmentModal
      appointment={appointment}
      practitioners={opts.practitioners ?? [DR]}
      onClose={vi.fn()}
      onSubmit={onSubmit}
      onFindConflicts={onFindConflicts}
    />,
  )
  return { onSubmit, onFindConflicts }
}

afterEach(cleanup)

describe('RescheduleAppointmentModal', () => {
  it('is named for a screen reader', () => {
    setup(single)
    expect(screen.getByRole('dialog', { name: S.appointment.rescheduleTitle })).toBeInTheDocument()
  })

  it('pre-fills the current slot and submits it unchanged', async () => {
    const { onSubmit } = setup(single)
    await waitFor(() => expect(screen.getByLabelText(S.appointment.duration)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: S.appointment.rescheduleConfirm }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        date: '2026-09-01',
        time: '09:00',
        durationMinutes: 30,
        appointmentType: 'consultation',
        practitionerId: 'user-1',
        resourceId: 'box-1',
        wholeSeries: false,
      }),
    )
  })

  it('passes an edited time and duration through', async () => {
    const { onSubmit } = setup(single)
    fireEvent.change(screen.getByLabelText(new RegExp(S.appointment.time)), {
      target: { value: '14:30' },
    })
    fireEvent.change(screen.getByLabelText(S.appointment.duration), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: S.appointment.rescheduleConfirm }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ time: '14:30', durationMinutes: 60, wholeSeries: false }),
      ),
    )
  })

  it('reassigns the practitioner when there is a picker', async () => {
    const { onSubmit } = setup(single, { practitioners: [DR, DR2] })
    fireEvent.change(screen.getByLabelText(S.appointment.practitioner), { target: { value: 'user-2' } })
    fireEvent.click(screen.getByRole('button', { name: S.appointment.rescheduleConfirm }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ practitionerId: 'user-2' })),
    )
  })

  it('offers no series toggle for a one-off appointment', () => {
    setup(single)
    expect(screen.queryByLabelText(S.appointment.rescheduleSeriesOption)).not.toBeInTheDocument()
  })

  it('applies to the whole series when the toggle is on', async () => {
    const { onSubmit } = setup(series)
    fireEvent.click(screen.getByLabelText(S.appointment.rescheduleSeriesOption))
    fireEvent.click(screen.getByRole('button', { name: S.appointment.rescheduleConfirm }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ wholeSeries: true })),
    )
  })

  it('WARNS on a clash but never blocks the save', async () => {
    const { onSubmit } = setup(single, {
      conflicts: [{ time: '09:15', label: 'Fatoumata Diallo — Médecine générale' }],
    })
    expect(await screen.findByText(/déjà 1 rendez-vous sur ce créneau/)).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: S.appointment.rescheduleConfirm })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
  })

  it('surfaces a hard-block error inline and stays open', async () => {
    const onClose = vi.fn()
    render(
      <RescheduleAppointmentModal
        appointment={single}
        practitioners={[DR]}
        onClose={onClose}
        onSubmit={() =>
          Promise.reject(Object.assign(new Error('nope'), { code: 'PRACTITIONER_UNAVAILABLE' }))
        }
        onFindConflicts={() => Promise.resolve([])}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: S.appointment.rescheduleConfirm }))
    expect(await screen.findByText(S.errors.practitionerUnavailable)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('RescheduleAppointmentModal — the same word as booking', () => {
  const motive = (id: string, label: string, durationMinutes: number, active = true) =>
    ({ id, label, durationMinutes, active, audience: 'public', sortOrder: 0 }) as VisitMotive

  it('offers the facility’s motives under "Motif", the booked one chosen, and carries a new one', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => {})
    render(
      <RescheduleAppointmentModal
        appointment={{ ...single, motiveId: 'm-old' }}
        practitioners={[DR]}
        motives={[motive('m-consult', 'Consultation', 20), motive('m-old', 'Ancien motif', 30, false)]}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    )
    const select = screen.getByRole('combobox', { name: S.appointment.motive })
    // The appointment keeps its archived motive on screen; nothing labelled "Type" is left.
    expect(select).toHaveValue('m-old')
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Consultation',
      'Ancien motif',
    ])
    fireEvent.change(select, { target: { value: 'm-consult' } })
    expect(screen.getByLabelText(S.appointment.duration)).toHaveValue('20')
    fireEvent.click(screen.getByRole('button', { name: S.appointment.rescheduleConfirm }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ motiveId: 'm-consult', durationMinutes: 20 })
  })
})
