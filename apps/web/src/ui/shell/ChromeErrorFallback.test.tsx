// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ChromeErrorFallback } from './ChromeErrorFallback'
import { ErrorBoundary } from './ErrorBoundary'

function Boom(): never {
  throw new Error('secondary chrome crash')
}

describe('ChromeErrorFallback (#302 — secondary chrome never fails silently)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows a visible, non-alarming status strip (never a blank)', () => {
    render(<ChromeErrorFallback />)
    // role=status, not alert: a crashed banner is not urgent enough to interrupt a screen reader.
    expect(screen.getByRole('status')).toHaveTextContent(/momentanément indisponible/i)
  })

  /**
   * What the three `ErrorBoundary` wrappers in `App.tsx` (install banner, PWA updater, inactivity
   * warning) render on a crash instead of `null`. A
   * child throw must surface a visible fallback — never vanish — while the default full-screen
   * boundary (its "reload" button) stays away so the shell is not brought down.
   */
  it('a crashing child under an ErrorBoundary with this fallback stays visible, confined', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary fallback={<ChromeErrorFallback />}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('status')).toHaveTextContent(/momentanément indisponible/i)
    expect(screen.queryByRole('button', { name: /recharger/i })).not.toBeInTheDocument()
  })
})
