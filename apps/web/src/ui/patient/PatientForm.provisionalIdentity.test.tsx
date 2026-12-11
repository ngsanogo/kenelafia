// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientForm } from './PatientForm'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'

/**
 * Provisional-identity flag (§7.1). Two invariants under test:
 *  1. the tri-state save shape
 *     `provisionalIdentity: provisionalIdentity ? true : prev?.provisionalIdentity ? false : undefined`
 *     — the same undefined-vs-explicit ternary as `active`, so an untouched save bumps no HLC and
 *     reconciliation writes an explicit `false`;
 *  2. the name requirement is relaxed only when the box is checked — a nameless save is refused
 *     otherwise, so the relaxation cannot leak to ordinary registration.
 * Asserts the exact value passed to the repository (edit mode: the section is open from the start).
 */

const session = {
  user: { role: 'Physician' },
  ctx: { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' },
} as unknown as Session

function patient(over: Partial<Patient> = {}): Patient {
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
    ...over,
  } as unknown as Patient
}

/** Mounts in edit mode with a mocked repo and returns the `update` mock, to inspect the saved fields. */
function renderWithSaveSpy(p: Patient) {
  const update = vi.fn((_id: string, fields: Record<string, unknown>) =>
    Promise.resolve({ id: 'p1', ...fields }),
  )
  const rt = {
    patientIndex: { findDuplicates: () => [], apply: () => {} },
    repos: { patients: { update } },
  } as unknown as AppRuntime
  render(
    <PatientForm
      rt={rt}
      session={session}
      patient={p}
      onSaved={() => {}}
      onOpenExisting={() => {}}
      onCancel={() => {}}
    />,
  )
  return update
}

async function savedFields(update: ReturnType<typeof vi.fn>): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole('button', { name: S.common.save }))
  await waitFor(() => expect(update).toHaveBeenCalled())
  return update.mock.calls[0][1] as Record<string, unknown>
}

describe('PatientForm — provisional identity (§7.1)', () => {
  afterEach(cleanup)

  it('marking an identity provisional sends an explicit provisionalIdentity:true', async () => {
    const update = renderWithSaveSpy(patient()) // flag absent = declared identity
    fireEvent.click(screen.getByLabelText(S.patient.provisionalIdentity))
    expect((await savedFields(update)).provisionalIdentity).toBe(true)
  })

  it('reconciling (unchecking on a provisional record) sends provisionalIdentity:false', async () => {
    const update = renderWithSaveSpy(patient({ provisionalIdentity: true }))
    fireEvent.click(screen.getByLabelText(S.patient.provisionalIdentity)) // uncheck (was checked)
    expect((await savedFields(update)).provisionalIdentity).toBe(false)
  })

  it('an untouched patient with a declared identity sends provisionalIdentity:undefined (no HLC bump)', async () => {
    const update = renderWithSaveSpy(patient())
    expect((await savedFields(update)).provisionalIdentity).toBeUndefined()
  })

  it('a provisional record saves with the name cleared — the name is no longer required', async () => {
    const update = renderWithSaveSpy(patient())
    fireEvent.click(screen.getByLabelText(S.patient.provisionalIdentity))
    fireEvent.change(screen.getByLabelText(S.patient.family), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText(S.patient.given), { target: { value: '' } })
    const fields = await savedFields(update)
    expect(fields.provisionalIdentity).toBe(true)
    expect(fields.family).toBe('')
    expect(fields.given).toEqual([])
  })

  it('WITHOUT the flag, a nameless save is refused — the relaxation is gated on the box', async () => {
    // Edit mode (birth already valid, so the name is the only blocker). With the box unchecked the
    // fields stay required, so emptying the name must NOT produce a write — whether the empty required
    // field is caught by the browser's constraint validation or by our `if (!provisionalIdentity)` guard.
    const update = renderWithSaveSpy(patient())
    fireEvent.change(screen.getByDisplayValue('Traoré'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await new Promise((r) => setTimeout(r, 0)) // flush the (a)synchronous save path
    expect(update).not.toHaveBeenCalled()
  })

  it('a new provisional patient is created without a name and without a duplicate pre-check', async () => {
    const create = vi.fn((fields: Record<string, unknown>) => Promise.resolve({ id: 'new', ...fields }))
    const findDuplicates = vi.fn(() => [])
    const rt = {
      patientIndex: { findDuplicates, apply: () => {} },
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
    fireEvent.click(screen.getByLabelText(S.patient.provisionalIdentity))
    // Birth date stays required — an apparent age is always knowable; fill the day field.
    const dateInput = container.querySelector('input[type="date"]')!
    fireEvent.change(dateInput, { target: { value: '1990-01-01' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0].provisionalIdentity).toBe(true)
    expect(create.mock.calls[0][0].family).toBe('')
    expect(findDuplicates).not.toHaveBeenCalled()
  })
})
