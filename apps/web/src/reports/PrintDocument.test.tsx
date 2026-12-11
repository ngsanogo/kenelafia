// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PrintDocument } from './PrintDocument'
import type { SiteSingleton } from '@kenelafia/domain/identity'

afterEach(cleanup)

const site = { name: 'CSCOM Test', city: 'Kati' } as unknown as SiteSingleton

describe('PrintDocument page size (CAI-04)', () => {
  it('defaults to A4 for clinical documents', () => {
    const { container } = render(
      <PrintDocument site={site} title="Ordonnance" onClose={() => {}}>
        <p>body</p>
      </PrintDocument>,
    )
    const root = container.querySelector('.printable')
    expect(root).toHaveAttribute('data-page-size', 'A4')
    expect(root?.className).not.toMatch(/printable--a5/)
    expect(screen.getByText('Ordonnance')).toBeInTheDocument()
  })

  it('marks A5 so the till receipt selects half-page paper', () => {
    const { container } = render(
      <PrintDocument site={site} title="Reçu" onClose={() => {}} pageSize="A5">
        <p>body</p>
      </PrintDocument>,
    )
    const root = container.querySelector('.printable')
    expect(root).toHaveAttribute('data-page-size', 'A5')
    expect(root?.className).toMatch(/printable--a5/)
  })
})
