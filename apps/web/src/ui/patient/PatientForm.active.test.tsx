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
 * The administrative active/inactive toggle and the undefined-vs-explicit save ternary
 * (`active: inactive ? false : prev?.active === false ? true : undefined`). `stripProtected` drops
 * `undefined` from an update patch, so the three arms mean three different things and only an
 * explicit `false`/`true` is a real write. Asserts the exact value passed to the repository,
 * mounting in edit mode (the section is open from the start).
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

describe('PatientForm — administrative active status (#83)', () => {
  afterEach(cleanup)

  it('marking an active patient inactive sends an explicit active:false', async () => {
    const update = renderWithSaveSpy(patient()) // active absent = active
    fireEvent.click(screen.getByLabelText(S.patient.inactive))
    expect((await savedFields(update)).active).toBe(false)
  })

  it('reactivating (unchecking inactive on a formerly-inactive record) sends active:true', async () => {
    const update = renderWithSaveSpy(patient({ active: false }))
    fireEvent.click(screen.getByLabelText(S.patient.inactive)) // uncheck (was checked)
    expect((await savedFields(update)).active).toBe(true)
  })

  it('an untouched active patient sends active:undefined (no HLC bump, not a spurious false)', async () => {
    const update = renderWithSaveSpy(patient())
    expect((await savedFields(update)).active).toBeUndefined()
  })
})
