// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientForm } from './PatientForm'
import { S, fmt } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'

/** Refusals render under their fields, focus the first, and block the write. */

const session = {
  user: { role: 'Physician' },
  ctx: { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' },
} as unknown as Session

function renderNew() {
  const create = vi.fn()
  const rt = {
    patientIndex: { findDuplicates: () => [], apply: () => {} },
    repos: { patients: { create } },
  } as unknown as AppRuntime
  const { container } = render(
    <PatientForm
      rt={rt}
      session={session}
      onSaved={() => {}}
      onOpenExisting={() => {}}
      onCancel={() => {}}
    />,
  )
  return { create, container }
}

afterEach(cleanup)

describe('PatientForm — refusals under their fields', () => {
  it('shows every refusal under its field, focuses the first, and writes nothing', () => {
    const { create, container } = renderNew()
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))

    expect(screen.getByText(S.validation.familyRequired)).toBeInTheDocument()
    expect(screen.getByText(S.validation.givenRequired)).toBeInTheDocument()
    expect(screen.getByText(S.validation.birthDateRequired)).toBeInTheDocument()
    expect(screen.getByLabelText(new RegExp(`^${S.patient.family}`))).toHaveFocus()
    // The birth-date refusal is tied to the date input, so a screen reader reads it with the field.
    const date = container.querySelector('input[type="date"]')!
    expect(date).toHaveAttribute('aria-invalid', 'true')
    expect(document.getElementById(date.getAttribute('aria-describedby')!)).toHaveTextContent(
      S.validation.birthDateRequired,
    )
    expect(create).not.toHaveBeenCalled()
  })

  it('clears a refusal as soon as its field is edited, and keeps the others', () => {
    renderNew()
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    fireEvent.change(screen.getByLabelText(new RegExp(`^${S.patient.family}`)), {
      target: { value: 'Traoré' },
    })
    expect(screen.queryByText(S.validation.familyRequired)).toBeNull()
    expect(screen.getByText(S.validation.givenRequired)).toBeInTheDocument()
  })

  it('refuses a death dated after today, under its field', () => {
    const { create, container } = renderNew()
    const type = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    type(new RegExp(`^${S.patient.family}`), 'Traoré')
    type(/^Prénom/, 'Awa')
    fireEvent.change(container.querySelector('input[type="date"]')!, {
      target: { value: '1990-03-15' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.patient.sectionAdmin }))
    fireEvent.click(screen.getByRole('checkbox', { name: S.patient.deceased }))
    type(S.patient.deceasedDate, '2999-01-01')
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    const refusal = fmt(S.validation.dateTooLate, { date: formatRecordedDate(todayLocalIso()) })
    expect(screen.getByLabelText(S.patient.deceasedDate)).toHaveAccessibleDescription(
      new RegExp(refusal),
    )
    expect(create).not.toHaveBeenCalled()
  })

  it('opens the optional section when an identifier is refused, so the refusal is in sight', () => {
    renderNew()
    fireEvent.click(screen.getByRole('button', { name: S.patient.sectionAdmin }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.patient.identifierAdd) }))
    fireEvent.change(screen.getByLabelText(new RegExp(`^${S.patient.identifierValue}`)), {
      target: { value: '123' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.patient.sectionAdmin }))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    expect(screen.getByRole('alert')).toHaveTextContent(S.validation.identifierNinaShape)
  })
})
