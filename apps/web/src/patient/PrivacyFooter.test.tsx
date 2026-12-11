// @vitest-environment jsdom
/** Pins foot = legal (+ privacy stub); account/language stay in chrome, not here. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { PrivacyFooter } from './PrivacyFooter'
import { P } from './strings'

describe('PrivacyFooter', () => {
  afterEach(cleanup)

  it('always offers the four legal links, even without a facility controller', () => {
    render(<PrivacyFooter controller={null} />)
    expect(screen.queryByText(P.privacy.title)).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: P.legal.navLabel })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.legal.links.confidentialite })).toHaveAttribute(
      'href',
      '/legal/confidentialite',
    )
  })

  it('is only the legal foot — no account door and no language switch', () => {
    render(<PrivacyFooter controller={null} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getAllByRole('link')).toHaveLength(4)
  })

  it('names the controller and points to the full privacy page when the facility is known', () => {
    render(<PrivacyFooter controller="Cabinet Démo · +00 00 00 00" />)
    expect(screen.getByText(P.privacy.title)).toBeInTheDocument()
    expect(screen.getByText(/Cabinet Démo/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.privacy.more })).toHaveAttribute(
      'href',
      '/legal/confidentialite',
    )
  })
})
