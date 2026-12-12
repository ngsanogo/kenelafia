// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientHouseholdPanel } from './PatientHouseholdPanel'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { foundPatients } from '@/test/foundPatients'

/**
 * Household dwelling (§7.3). Two invariants at the screen level: the dwelling recorded on the head
 * is shown on every member's chart, and an edit is written to the head's record — the single
 * anchor — even when made from a plain member's chart.
 */

const session = {
  user: { role: 'Physician' },
  ctx: { siteId: 's', deviceId: 'd', userId: 'u', role: 'Physician' },
} as unknown as Session

function patient(over: Partial<Patient>): Patient {
  return {
    id: 'x',
    kind: 'Patient',
    readableId: 'CSK-1',
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1990-01-01',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  } as unknown as Patient
}

function setup(members: Patient[], current: Patient) {
  const update = vi.fn((id: string, fields: Record<string, unknown>) =>
    Promise.resolve({ ...members.find((m) => m.id === id), ...fields }),
  )
  const rt = {
    patientIndex: { all: () => members, apply: () => {}, search: () => foundPatients() },
    repos: {
      patients: {
        get: (id: string) => Promise.resolve(members.find((m) => m.id === id) ?? current),
        update,
      },
    },
  } as unknown as AppRuntime
  render(<PatientHouseholdPanel rt={rt} session={session} patient={current} onOpenPatient={() => {}} />)
  return update
}

describe('PatientHouseholdPanel — dwelling (§7.3 / #282)', () => {
  afterEach(cleanup)

  it("shows the head's dwelling on a plain member's chart", async () => {
    const head = patient({
      id: 'head',
      given: ['Zeinab'],
      householdId: 'h1',
      householdHead: true,
      housing: { wallMaterial: 'concrete', waterAccess: 'onsite' },
    })
    const me = patient({ id: 'me', given: ['Awa'], householdId: 'h1' })
    setup([head, me], me)
    // The reload effect populates the roster; the head's dwelling then renders for this member.
    expect(await screen.findByText(S.patient.wallMaterials.concrete)).toBeInTheDocument()
    expect(screen.getByText(S.patient.utilityAccess.onsite)).toBeInTheDocument()
  })

  it("writes the dwelling to the HEAD even when edited from a member's chart", async () => {
    const head = patient({
      id: 'head',
      given: ['Zeinab'],
      householdId: 'h1',
      householdHead: true,
      housing: { wallMaterial: 'concrete' },
    })
    const me = patient({ id: 'me', given: ['Awa'], householdId: 'h1' })
    const update = setup([head, me], me)
    fireEvent.click(await screen.findByRole('button', { name: S.patient.editDwelling }))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    const [id, fields] = update.mock.calls[0]
    expect(id).toBe('head') // the anchor — not the viewed member 'me'
    expect((fields as { housing: unknown }).housing).toEqual({ wallMaterial: 'concrete' })
  })

  it('invites designating a head when none is set, rather than losing the dwelling', async () => {
    const me = patient({ id: 'me', given: ['Awa'], householdId: 'h1' }) // in a household, no head
    setup([me], me)
    expect(await screen.findByText(S.patient.dwellingNeedsHead)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.patient.editDwelling })).not.toBeInTheDocument()
  })
})
