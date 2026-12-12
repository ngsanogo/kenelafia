// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PrintPatientCard } from './PrintPatientCard'
import type { Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'

/**
 * Printable patient identity card: the record number rendered as a scannable Code 39
 * barcode (an SVG with the record number as its accessible name) plus human-readable identity and any
 * structured identifiers. The card always shows the id in plain text too — the barcode never stands
 * alone.
 */
const site = { name: 'CSCOM Test', city: 'Kati' } as unknown as SiteSingleton

const patient = {
  readableId: 'CSK-26A0042K',
  family: 'Traoré',
  given: ['Awa'],
  gender: 'female',
  birthDate: '1998-05-10',
  birthDateEstimated: false,
  identifiers: [{ system: 'nina', value: '12345678901234A' }],
} as unknown as Patient

describe('PrintPatientCard', () => {
  afterEach(cleanup)

  it('prints the letterhead, the identity, and the record number in plain text', () => {
    render(<PrintPatientCard patient={patient} site={site} onClose={() => {}} />)
    expect(screen.getByText('CSCOM Test')).toBeInTheDocument()
    expect(screen.getByText('Traoré Awa')).toBeInTheDocument()
    // Record number appears in the identity list AND under the barcode — never barcode-only.
    expect(screen.getAllByText('CSK-26A0042K').length).toBeGreaterThanOrEqual(2)
  })

  it('renders a scannable barcode whose accessible name is the record number', () => {
    render(<PrintPatientCard patient={patient} site={site} onClose={() => {}} />)
    const barcode = screen.getByRole('img', { name: 'CSK-26A0042K' })
    expect(barcode.tagName.toLowerCase()).toBe('svg')
    // A real barcode: several black bars (rects) were drawn.
    expect(barcode.querySelectorAll('rect').length).toBeGreaterThan(10)
  })

  it('shows structured identifiers (NINA) human-readable, never validating the check letter', () => {
    render(<PrintPatientCard patient={patient} site={site} onClose={() => {}} />)
    expect(screen.getByText('12345678901234A')).toBeInTheDocument()
  })

  it('calls a national number by the name written with it', () => {
    const identifiers = [{ system: 'national' as const, name: 'NNI', value: '1840 0751' }]
    render(<PrintPatientCard patient={{ ...patient, identifiers }} site={site} onClose={() => {}} />)
    expect(screen.getByText('NNI')).toBeInTheDocument()
    expect(screen.getByText('1840 0751')).toBeInTheDocument()
  })
})
