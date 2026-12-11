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
 * New registrations default gender to `unknown`. Sex-keyed consumers (growth, mother-link) treat a
 * concrete gender as fact and abstain on `unknown`.
 */

const session = {
  user: { role: 'Physician' },
  ctx: { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' },
} as unknown as Session

describe('PatientForm — gender default', () => {
  afterEach(cleanup)

  it('a new registration with the gender field untouched persists unknown, not a guessed female', async () => {
    const create = vi.fn((fields: Record<string, unknown>) => Promise.resolve({ id: 'new', ...fields }))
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
    // Provisional path: save without touching gender (avoids required-name lookups).
    fireEvent.click(screen.getByLabelText(S.patient.provisionalIdentity))
    const dateInput = container.querySelector('input[type="date"]')!
    fireEvent.change(dateInput, { target: { value: '1990-01-01' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0].gender).toBe('unknown')
  })

  it('editing an existing patient keeps their recorded gender', async () => {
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
        patient={
          {
            id: 'p1',
            kind: 'Patient',
            readableId: 'CSK-1',
            family: 'Traoré',
            given: ['Moussa'],
            gender: 'male',
            birthDate: '1994-05-02',
            birthDatePrecision: 'day',
            birthDateEstimated: false,
          } as unknown as Patient
        }
        onSaved={() => {}}
        onOpenExisting={() => {}}
        onCancel={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    // Not sent at all: the repository keeps what is recorded.
    expect(update.mock.calls[0][1]).not.toHaveProperty('gender')
  })
})
