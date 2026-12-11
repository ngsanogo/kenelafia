// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { PreventionDueBanner } from './PreventionDueBanner'

afterEach(cleanup)

describe('PreventionDueBanner', () => {
  it('renders nothing when no prevention dose is recorded this visit', () => {
    const { container } = render(<PreventionDueBanner values={{}} visitDateIso="2026-01-01" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the next VAT dose date derived from a recorded VAT1', () => {
    render(<PreventionDueBanner values={{ 'vat-dose': 'VAT1' }} visitDateIso="2026-01-01" />)
    expect(screen.getByText(S.encounter.preventionDueTitle)).toBeInTheDocument()
    // Assert year only: formatDayLong is locale-dependent (VAT2 = VAT1 + 28 days → 2026).
    expect(screen.getByText(/Vaccination antitétanique/)).toBeInTheDocument()
    expect(screen.getByText(/2026/)).toBeInTheDocument()
  })

  it('advances a periodic status only when it was done this visit (boolean true)', () => {
    const { container: notDone } = render(
      <PreventionDueBanner values={{ deparasitage: false }} visitDateIso="2026-01-01" />,
    )
    expect(notDone).toBeEmptyDOMElement()

    render(<PreventionDueBanner values={{ deparasitage: true }} visitDateIso="2026-01-01" />)
    expect(screen.getByText(/Déparasitage/)).toBeInTheDocument()
  })

  it('renders nothing past the final dose of a series', () => {
    const { container } = render(
      <PreventionDueBanner values={{ 'vat-dose': 'VAT5' }} visitDateIso="2026-01-01" />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})
