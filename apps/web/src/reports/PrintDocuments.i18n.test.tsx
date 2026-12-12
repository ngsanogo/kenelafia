// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { PrintRegister } from './PrintRegister'
import { PrintCarnet } from './PrintCarnet'
import type { RegisterData } from './register'
import type { CarnetData } from './carnet'

/**
 * Every string in these two print views must go through i18n: `fmt` leaves an unmatched
 * `{placeholder}` in the output VERBATIM and silently, so a renamed variable prints
 * `Registre CPN — {site}` on a document handed to an administration.
 */

const registerData: RegisterData = {
  siteName: 'CSCOM Test',
  periodStart: '2026-01-01',
  periodEnd: '2026-03-31',
  generatedAt: '2026-04-02',
  rows: [
    {
      readableId: 'CSK-1A2B3C',
      name: 'Traoré Awa',
      age: '27',
      village: 'Kati',
      visits: 'CPN1, CPN2',
      reference: true,
    },
  ],
}

const carnetData: CarnetData = {
  siteName: 'CSCOM Test',
  title: S.carnet.title,
  generatedAt: '2026-04-02',
  identity: [{ label: 'Nom', value: 'Traoré Awa' }],
  pregnancy: [{ label: 'DDR', value: '2026-01-05' }],
  flowsheet: { columns: [], rows: [] },
  patientId: '00000000-0000-4000-8000-0000000000a1',
}

const WEIGHT = {
  conceptCode: 'poids',
  label: 'Poids',
  unit: 'kg',
  graphable: true,
  cells: [{ display: '62,5', numeric: 62.5 }],
}

afterEach(cleanup)

describe('printed documents go through i18n', () => {
  it('renders the register header and columns from the bundle', () => {
    render(<PrintRegister data={registerData} onClose={() => {}} />)

    expect(screen.getByText(S.register.printNotice)).toBeInTheDocument()
    expect(screen.getByText(S.register.colFile)).toBeInTheDocument()
    expect(screen.getByText(S.register.colReferral)).toBeInTheDocument()
    expect(screen.getByText(S.register.referred)).toBeInTheDocument()
  })

  it('substitutes every register placeholder — no raw {token} reaches the paper', () => {
    const { container } = render(<PrintRegister data={registerData} onClose={() => {}} />)

    expect(screen.getByText(/CSCOM Test/)).toBeInTheDocument()
    expect(screen.getByText(/1 janv\. 2026.*31 mars 2026/)).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/\{[a-z]+\}/i)
  })

  it('renders the empty register through the bundle', () => {
    render(<PrintRegister data={{ ...registerData, rows: [] }} onClose={() => {}} />)

    expect(screen.getByText(S.register.printEmpty)).toBeInTheDocument()
  })

  it('dates a visit of the booklet with its month in words: 04-12 reads as 4 December', () => {
    const columns = [{ encounterId: 'e1', date: '2026-04-12', gaDays: 170, gaLabel: '24 SA + 2 j' }]
    render(
      <PrintCarnet
        data={{ ...carnetData, flowsheet: { columns, rows: [WEIGHT] } }}
        onClose={() => {}}
      />,
    )

    expect(screen.getByText('12 avr.')).toBeInTheDocument()
    expect(screen.getByText('24 SA')).toBeInTheDocument()
  })

  it('renders the booklet sections and footer from the bundle', () => {
    const { container } = render(<PrintCarnet data={carnetData} onClose={() => {}} />)

    expect(screen.getByText(S.carnet.sectionIdentity)).toBeInTheDocument()
    expect(screen.getByText(S.carnet.sectionFlowsheet)).toBeInTheDocument()
    expect(screen.getByText(S.carnet.flowsheetEmpty)).toBeInTheDocument()
    expect(screen.getByText(S.carnet.printFooter)).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/\{[a-z]+\}/i)
  })

  it('both views share the one print/close pair rather than restating it', () => {
    render(<PrintRegister data={registerData} onClose={() => {}} />)
    expect(screen.getByText(S.documents.print)).toBeInTheDocument()
    expect(screen.getByText(S.documents.close)).toBeInTheDocument()
  })
})
