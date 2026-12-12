// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientList } from './PatientList'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'
import { foundPatients } from '@/test/foundPatients'

/**
 * Patient list (§7.1): a provisional record shows `PROV-`, the placeholder name, and the badge;
 * a confirmed record shows none of these.
 */

function patient(over: Partial<Patient>): Patient {
  return {
    id: over.id ?? 'x',
    kind: 'Patient',
    readableId: 'CSK-26A0042K',
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    ...over,
  } as unknown as Patient
}

function renderList(results: Patient[]) {
  const rt = {
    patientIndex: { search: () => foundPatients(...results), size: results.length },
  } as unknown as AppRuntime
  render(<PatientList rt={rt} onOpen={() => {}} onNew={() => {}} />)
}

describe('PatientList — provisional identity display (§7.1)', () => {
  afterEach(cleanup)

  it('shows the PROV- prefix, the "non identifié" name and the badge for a provisional record', () => {
    renderList([patient({ id: 'u', provisionalIdentity: true, family: '', given: [] })])
    expect(screen.getAllByText(/PROV-CSK-26A0042K/)[0]).toBeInTheDocument()
    expect(screen.getByText(S.patient.provisionalIdentityName)).toBeInTheDocument()
    expect(screen.getByText(S.patient.flagProvisionalIdentity)).toBeInTheDocument()
  })

  it('shows the plain id, the real name and no badge for a confirmed record', () => {
    renderList([patient({ id: 'c' })])
    expect(screen.getAllByText(/CSK-26A0042K/)[0]).toBeInTheDocument()
    expect(screen.queryByText(/PROV-/)).not.toBeInTheDocument()
    expect(screen.getByText('Traoré Awa')).toBeInTheDocument()
    expect(screen.queryByText(S.patient.flagProvisionalIdentity)).not.toBeInTheDocument()
  })
})
