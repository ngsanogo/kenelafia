// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { BookingLinkPanel } from './BookingLinkPanel'

describe('BookingLinkPanel', () => {
  afterEach(() => cleanup())

  it('shows the public address when the practice is verified', () => {
    render(<BookingLinkPanel siteId="site-1" verified />)
    const expected = `${window.location.origin}/rdv/site-1`
    expect(screen.getByText(expected)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ouvrir la page' })).toHaveAttribute('href', '/rdv/site-1')
  })

  it('explains the gate when the practice is not yet verified', () => {
    render(<BookingLinkPanel siteId="site-1" verified={false} />)
    expect(screen.getByText(/vérif/i)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Ouvrir la page' })).not.toBeInTheDocument()
  })
})
