// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { BookAppointmentModal, type BookAppointmentDraft } from './BookAppointmentModal'
import type { SlotConflictView } from './useSlotConflicts'
import { getProgram } from '@/clinical/catalog'
import type { User } from '@kenelafia/domain/entities'
import { S } from '@/i18n'

/**
 * What these tests cover: what the SCREEN does with the slot rule. The rule itself is proved
 * separately, in pure form (`domain/appointmentSlot.test.ts`), and its database access in
 * `repo/appointments.test.ts` — neither is re-tested here: we check that the modal DISPLAYS the
 * warning, does NOT BLOCK, and passes the chosen duration through faithfully.
 */

const program = getProgram('vitals')!
const DR: User = { id: 'user-1', name: 'Dr Traoré', role: 'Physician' } as User

/** The real callback signatures — declared so that the assertions are typed. */
type SubmitFn = (draft: BookAppointmentDraft) => Promise<void>
type FindConflictsFn = (
  date: string,
  time: string,
  practitionerId: string,
  durationMinutes: number,
  resourceId: string | undefined,
) => Promise<SlotConflictView[]>

function setup(conflicts: SlotConflictView[] = []) {
  const onSubmit = vi.fn<SubmitFn>(async () => {})
  const onFindConflicts = vi.fn<FindConflictsFn>(() => Promise.resolve(conflicts))
  render(
    <BookAppointmentModal
      program={program}
      practitioners={[DR]}
      defaultPractitionerId={DR.id}
      onClose={vi.fn()}
      onSubmit={onSubmit}
      onFindConflicts={onFindConflicts}
    />,
  )
  return { onSubmit, onFindConflicts }
}

afterEach(cleanup)

describe('BookAppointmentModal — free slot', () => {
  it('shows no warning at all', async () => {
    setup()
    await waitFor(() => expect(screen.getByLabelText(S.appointment.duration)).toBeInTheDocument())
    expect(screen.queryByText(/rendez-vous sur ce créneau/)).not.toBeInTheDocument()
  })

  it('is named for a screen reader', () => {
    setup()
    expect(screen.getByRole('dialog', { name: S.appointment.new })).toBeInTheDocument()
  })

  it('books with the default duration (30 min), no recurrence', async () => {
    const { onSubmit } = setup()
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          time: '09:00',
          reason: undefined,
          practitionerId: DR.id,
          durationMinutes: 30,
          resourceId: undefined,
          recurrence: undefined,
        }),
      ),
    )
  })

  it('passes the chosen duration through', async () => {
    const { onSubmit } = setup()
    fireEvent.change(screen.getByLabelText(S.appointment.duration), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ durationMinutes: 60 })),
    )
  })

  it('defaults to the "consultation" type', async () => {
    const { onSubmit } = setup()
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ appointmentType: 'consultation', durationMinutes: 30 }),
      ),
    )
  })

  it('picking a type pre-fills its default duration (#39)', async () => {
    const { onSubmit } = setup()
    // "follow-up" defaults to 15 min — a value different from the initial 30, so a broken handler
    // would leave 30 and flip this assertion.
    fireEvent.change(screen.getByLabelText(S.appointment.motive), { target: { value: 'follow-up' } })
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ appointmentType: 'follow-up', durationMinutes: 15 }),
      ),
    )
  })

  it('a manual duration override survives (type pre-fill does not fight the operator)', async () => {
    const { onSubmit } = setup()
    fireEvent.change(screen.getByLabelText(S.appointment.motive), { target: { value: 'follow-up' } })
    // Operator then overrides to 45; the later manual choice must win.
    fireEvent.change(screen.getByLabelText(S.appointment.duration), { target: { value: '45' } })
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ appointmentType: 'follow-up', durationMinutes: 45 }),
      ),
    )
  })

  const countField = () =>
    screen.getByRole('textbox', { name: new RegExp(S.appointment.recurrenceCount) })
  const typeCount = (text: string) => {
    fireEvent.change(countField(), { target: { value: text } })
    fireEvent.blur(countField())
  }

  it('takes the number of appointments as it is typed, and refuses more than a series may hold', async () => {
    const { onSubmit } = setup()
    const book = () => fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    fireEvent.click(screen.getByLabelText(S.appointment.repeat))
    // Emptied before the new number is typed: nothing comes back in the field by itself.
    fireEvent.change(countField(), { target: { value: '' } })
    expect(countField()).toHaveValue('')
    typeCount('112')
    expect(countField()).toHaveValue('112')
    expect(countField()).toBeInvalid()
    book()
    expect(onSubmit).not.toHaveBeenCalled()

    typeCount('12')
    book()
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ recurrence: { frequency: 'weekly', interval: 1, count: 12 } }),
      ),
    )
  })

  it('books a RECURRING series when "repeat" is on (#39)', async () => {
    const { onSubmit } = setup()
    fireEvent.click(screen.getByLabelText(S.appointment.repeat))
    // Choose a NON-default frequency ('monthly' ≠ the initial 'weekly'), so a broken frequency
    // select handler would flip the assertion — not a value the component already starts with.
    fireEvent.change(screen.getByLabelText(S.appointment.recurrenceFrequency), {
      target: { value: 'monthly' },
    })
    typeCount('6')
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ recurrence: { frequency: 'monthly', interval: 1, count: 6 } }),
      ),
    )
  })
})

describe('BookAppointmentModal — slot already taken', () => {
  const conflicts: SlotConflictView[] = [{ time: '09:15', label: 'Fatoumata Diallo — Constantes' }]

  it('WARNS, naming who already occupies the slot', async () => {
    setup(conflicts)
    expect(await screen.findByText(/déjà 1 rendez-vous sur ce créneau/)).toBeInTheDocument()
    expect(screen.getByText(/Fatoumata Diallo/)).toBeInTheDocument()
    expect(screen.getByText('09:15')).toBeInTheDocument()
  })

  it('does NOT BLOCK: overbooking stays possible, the practitioner decides', async () => {
    const { onSubmit } = setup(conflicts)
    await screen.findByText(/déjà 1 rendez-vous sur ce créneau/)
    const submit = screen.getByRole('button', { name: S.appointment.book })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
  })

  it('re-checks the slot when the time changes', async () => {
    const { onFindConflicts } = setup(conflicts)
    await screen.findByText(/déjà 1 rendez-vous sur ce créneau/)
    const callsBefore = onFindConflicts.mock.calls.length
    // Regex: REQUIRED fields carry a mandatory marker in their accessible name
    // ("Time *") — an exact label would not find them.
    fireEvent.change(screen.getByLabelText(new RegExp(S.appointment.time)), {
      target: { value: '14:30' },
    })
    await waitFor(() => expect(onFindConflicts.mock.calls.length).toBeGreaterThan(callsBefore))
    expect(onFindConflicts).toHaveBeenLastCalledWith(expect.any(String), '14:30', DR.id, 30, undefined)
  })

  it('a failed conflict lookup WARNS but never prevents booking', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => {})
    const onFindConflicts = vi.fn<FindConflictsFn>(() => Promise.reject(new Error('base indisponible')))
    render(
      <BookAppointmentModal
        program={program}
        practitioners={[DR]}
        defaultPractitionerId={DR.id}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        onFindConflicts={onFindConflicts}
      />,
    )
    await waitFor(() => expect(onFindConflicts).toHaveBeenCalled())
    expect(await screen.findByText(S.appointment.conflictCheckFailed)).toBeInTheDocument()
    expect(screen.queryByText(/rendez-vous sur ce créneau/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
  })
})

describe('BookAppointmentModal — the facility’s motives', () => {
  const motive = (id: string, label: string, durationMinutes: number, practitionerIds?: string[]) =>
    ({
      id,
      label,
      durationMinutes,
      practitionerIds,
      audience: 'public',
      active: true,
      sortOrder: 0,
    }) as never

  it('books a motive, its duration pre-filled, at the next free time the agenda gives', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => {})
    const onFindNextFree = vi.fn(async () => ({
      start: '2026-10-13T09:40:00',
      end: '2026-10-13T10:00:00',
    }))
    render(
      <BookAppointmentModal
        program={program}
        practitioners={[DR]}
        defaultPractitionerId={DR.id}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        motives={[
          motive('m-ultra', 'Échographie', 45, ['someone-else']),
          motive('m-consult', 'Consultation', 20),
        ]}
        onFindNextFree={onFindNextFree}
      />,
    )
    // The ultrasound is another clinician's: only the consultation is offered, at 20 minutes.
    const select = screen.getByLabelText(S.appointment.motive)
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Consultation'])
    await waitFor(() => expect(screen.getByLabelText(S.appointment.duration)).toHaveValue('20'))

    fireEvent.click(screen.getByRole('button', { name: S.appointment.nextFree }))
    await waitFor(() =>
      expect(screen.getByLabelText(new RegExp(`^${S.appointment.date}`))).toHaveValue('2026-10-13'),
    )
    expect(screen.getByLabelText(new RegExp(`^${S.appointment.time}`))).toHaveValue('09:40')

    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      motiveId: 'm-consult',
      durationMinutes: 20,
      date: '2026-10-13',
      time: '09:40',
    })
  })

  it('says so when the agenda has no free time for the motive', async () => {
    render(
      <BookAppointmentModal
        program={program}
        practitioners={[DR]}
        defaultPractitionerId={DR.id}
        onClose={vi.fn()}
        onSubmit={vi.fn<SubmitFn>(async () => {})}
        motives={[motive('m-consult', 'Consultation', 20)]}
        onFindNextFree={async () => null}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: S.appointment.nextFree }))
    expect(await screen.findByText(S.appointment.nextFreeNone)).toBeInTheDocument()
  })
})
