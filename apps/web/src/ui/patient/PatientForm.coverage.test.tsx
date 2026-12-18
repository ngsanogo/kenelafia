// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientForm } from './PatientForm'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { CoverageType, Patient } from '@kenelafia/domain/entities'

/**
 * Render of the coverage editor: proves the conditional wiring — the insurer fields (organisation,
 * rate…) only appear for an insurer type (AMO/mutuelle/autre), never for out-of-pocket or waiver
 * coverage. Normalisation is tested separately (`domain/coverage.test.ts`). Mounted in edit mode
 * (the additional information section is open from the start).
 */

const rt = { patientIndex: { findDuplicates: () => [] }, repos: {} } as unknown as AppRuntime
// The `ctx` carries the role: `savePatient` requires `patient:write`. An empty ctx would represent
// no real session, so the test would run in a state the product never produces.
const session = {
  user: { role: 'Physician' },
  ctx: { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' },
} as unknown as Session

/** Minimal patient in edit mode, carrying the wanted coverage type. */
function patientWith(type: CoverageType, payer?: string): Patient {
  return {
    id: 'p1',
    kind: 'Patient',
    readableId: 'CSK-1',
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    coverage: { type, payer },
  } as unknown as Patient
}

function renderForm(patient: Patient) {
  render(
    <PatientForm
      rt={rt}
      session={session}
      patient={patient}
      onSaved={() => {}}
      onOpenExisting={() => {}}
      onCancel={() => {}}
    />,
  )
}

afterEach(() => setActiveLocale('fr'))

function typeField(label: string, text: string) {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value: text } })
  fireEvent.blur(field)
}

describe('PatientForm — coverage editor (1.12)', () => {
  afterEach(cleanup)

  it('INSURER type (AMO) → shows the insurer fields plus the existing value', () => {
    renderForm(patientWith('amo', 'CANAM'))
    expect(screen.getByText(S.coverage.payer)).toBeInTheDocument()
    expect(screen.getByText(S.coverage.rate)).toBeInTheDocument()
    expect(screen.getByDisplayValue('CANAM')).toBeInTheDocument()
  })

  it('self-pay type → NO insurer field', () => {
    renderForm(patientWith('self-pay'))
    expect(screen.queryByText(S.coverage.payer)).toBeNull()
  })

  it('program type (free-of-charge scheme) → dedicated note, no insurer field', () => {
    renderForm(patientWith('program'))
    expect(screen.queryByText(S.coverage.payer)).toBeNull()
    expect(screen.getByText(S.coverage.programNote)).toBeInTheDocument()
  })
})

describe('PatientForm — SAVE persists the coverage (1.12)', () => {
  afterEach(cleanup)

  /** Mounts in edit mode with a mocked repo and returns the `update` mock, to inspect the saved fields. */
  function renderWithSaveSpy(patient: Patient) {
    const update = vi.fn((_id: string, fields: Record<string, unknown>) =>
      Promise.resolve({ id: 'p1', ...fields }),
    )
    const rt2 = {
      patientIndex: { findDuplicates: () => [], apply: () => {} },
      repos: { patients: { update } },
    } as unknown as AppRuntime
    render(
      <PatientForm
        rt={rt2}
        session={session}
        patient={patient}
        onSaved={() => {}}
        onOpenExisting={() => {}}
        onCancel={() => {}}
      />,
    )
    return update
  }

  it('INSURER coverage → the normalised coverage field is passed to the repository', async () => {
    const update = renderWithSaveSpy(patientWith('amo', 'CANAM'))
    fireEvent.change(screen.getByDisplayValue('CANAM'), { target: { value: ' INPS ' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][1].coverage).toEqual({ type: 'amo', payer: 'INPS' })
  })

  it('insurer reset to self-pay → an explicit self-pay, so that the insurer is erased', async () => {
    const update = renderWithSaveSpy(patientWith('amo', 'CANAM'))
    // React Aria's Select opens on keyboard activation of its trigger (see primitives.test.tsx).
    const trigger = screen.getByRole('button', { name: new RegExp(S.coverage.type) })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('option', { name: S.coverage.typeSelfPay }))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][1].coverage).toEqual({ type: 'self-pay' })
  })

  it('keeps a rate written with a comma, and a ceiling written as thousands', async () => {
    setActiveLocale('fr')
    const update = renderWithSaveSpy(patientWith('amo', 'CANAM'))
    typeField(S.coverage.rate, '80,5')
    typeField(fmt(S.coverage.ceiling, { currency: 'FCFA' }), '150.000')
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][1].coverage).toEqual({
      type: 'amo',
      payer: 'CANAM',
      ratePercent: 80.5,
      ceilingXof: 150_000,
    })
  })

  it('reads an English grouped ceiling as thousands', async () => {
    setActiveLocale('en')
    const update = renderWithSaveSpy(patientWith('amo', 'CANAM'))
    typeField(fmt(S.coverage.ceiling, { currency: 'FCFA' }), '150,000')
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][1].coverage).toMatchObject({ ceilingXof: 150_000 })
  })

  it('does not save a rate it could not read', () => {
    const update = renderWithSaveSpy(patientWith('amo', 'CANAM'))
    typeField(S.coverage.rate, '80,555')
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    expect(update).not.toHaveBeenCalled()
    expect(screen.getByLabelText(S.coverage.rate)).toBeInvalid()
  })

  it('untouched coverage → not sent, so that a colleague’s change is kept', async () => {
    const update = renderWithSaveSpy(patientWith('amo', 'CANAM'))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][1]).not.toHaveProperty('coverage')
  })
})
