// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Patient } from '@kenelafia/domain/entities'
import type { PatientSearch } from '@/repo/patientIndex'
import { S } from '@/i18n'
import { foundPatients } from '@/test/foundPatients'
import { PatientPicker } from './PatientPicker'

const awa = (id: string, readableId: string, gender: Patient['gender']): Patient =>
  ({
    id,
    readableId,
    family: 'Traoré',
    given: ['Awa'],
    gender,
    birthDate: '1990-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
  }) as unknown as Patient

const first = awa('p1', 'CSK-00001-A', 'female')
const second = awa('p2', 'CSK-00002-B', 'female')

function show(found: PatientSearch | null, onPick: (p: Patient) => void = () => {}) {
  render(<PatientPicker label="Patient" query="awa" onQuery={() => {}} found={found} onPick={onPick} />)
}

describe('PatientPicker', () => {
  afterEach(cleanup)

  it('tells two people of the same name apart by their record number', () => {
    const onPick = vi.fn()
    show(foundPatients(first, second), onPick)

    fireEvent.click(screen.getByRole('button', { name: /CSK-00002-B/ }))

    expect(onPick).toHaveBeenCalledExactlyOnceWith(second)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(S.patient.searchMore)).toBeNull()
  })

  it('says that the records shown are near names, not the person typed', () => {
    show({ patients: [first], closest: true, more: false })

    expect(screen.getByRole('status')).toHaveTextContent(S.patient.searchClosest)
  })

  it('says that others answer too', () => {
    show({ patients: [first], closest: false, more: true })

    expect(screen.getByText(S.patient.searchMore)).toBeInTheDocument()
  })

  it('says that nobody was found', () => {
    show(foundPatients())
    expect(screen.getByRole('status')).toHaveTextContent(S.patient.emptySearch)
  })

  it('says nothing before a search', () => {
    show(null)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('puts the caret in the search field when the picker opens', () => {
    show(null)
    expect(screen.getByRole('searchbox', { name: 'Patient' })).toHaveFocus()
  })
})
