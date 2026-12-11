// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ScreenFallback } from './ScreenFallback'
import { S } from '@/i18n'

/**
 * Locks the a11y + i18n contract of the screen-loading indicator: `role="status"` (announced to
 * screen readers) and its text coming from i18n, never hard-coded.
 */
describe('ScreenFallback (loading indicator — step 2.9)', () => {
  afterEach(cleanup)

  it('exposes role="status" (loading announced to screen readers)', () => {
    render(<ScreenFallback />)
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('shows the loading label via i18n (no hard-coded text)', () => {
    render(<ScreenFallback />)
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
  })
})
