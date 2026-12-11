// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { InactivityWarningBanner } from './InactivityWarningBanner'

describe('InactivityWarningBanner', () => {
  afterEach(cleanup)

  it('renders nothing when not visible', () => {
    const { container } = render(<InactivityWarningBanner visible={false} remainingMs={120_000} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the countdown while warning', () => {
    render(<InactivityWarningBanner visible remainingMs={95_000} />)
    expect(screen.getByRole('status')).toHaveTextContent(/Inactivité détectée/i)
    expect(screen.getByRole('status')).toHaveTextContent(/95/)
  })
})
