// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ClinicalContentWarning } from './ClinicalContentWarning'
import { __resetContentTrustForTests, __setContentTrustForTests } from '@/clinical/contentTrust'

/**
 * UI RENDER tests (@testing-library). The banner is for integrity failure only — a draft pack
 * is not shown as a clinician-facing disclaimer.
 */
describe('ClinicalContentWarning', () => {
  afterEach(() => {
    cleanup()
    __resetContentTrustForTests()
  })

  it('renders nothing while the clinical pack is draft (no disclaimer banner)', () => {
    const { container } = render(<ClinicalContentWarning />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a REINFORCED message when content integrity is compromised', () => {
    __setContentTrustForTests({
      state: 'hash-mismatch',
      status: { status: 'draft' },
      integrityFailure: true,
    })
    render(<ClinicalContentWarning />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(/contenu clinique de l’application n’est pas reconnu/i)
  })

  it('renders nothing when the content is verified and approved', () => {
    __setContentTrustForTests({
      state: 'verified-approved',
      status: {
        status: 'clinician-approved',
        approvedBy: 'Dr Aïcha Traoré',
        country: 'ML',
        approvedAt: '2026-07-11',
        contentVersion: '0.2.0',
      },
      integrityFailure: false,
    })
    const { container } = render(<ClinicalContentWarning />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
