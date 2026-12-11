// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ErrorBoundary } from './ErrorBoundary'
import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'

function Boom(): never {
  throw new Error('simulated crash')
}

/** An exception whose NAME AND message carry patient data. */
class TraoreAwaNotFoundError extends Error {
  constructor() {
    super('Patient Traoré Awa (IPP 2026-0042) not found')
    this.name = 'TraoreAwaNotFoundError'
  }
}
function BoomWithPhi(): never {
  throw new TraoreAwaNotFoundError()
}

describe('ErrorBoundary (render — resilience §6)', () => {
  afterEach(() => {
    cleanup() // no globals:true → explicit DOM cleanup between tests
    vi.restoreAllMocks()
  })

  it('renders the children when nothing goes wrong', () => {
    render(
      <ErrorBoundary>
        <p>normal content</p>
      </ErrorBoundary>,
    )
    expect(screen.getByText('normal content')).toBeInTheDocument()
  })

  it('shows a fallback (never a blank page) plus a reload button when a child crashes', () => {
    // React logs the caught error: we silence console.error to keep the test output clean.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /recharger/i })).toBeInTheDocument()
    expect(screen.queryByText('normal content')).not.toBeInTheDocument()
  })

  it('with `fallback`, shows the CONTAINED fallback provided instead of the full-screen one (containment §6)', () => {
    // Guarantees that a module screen failure does not bring the whole shell down: the caller
    // supplies a local fallback, and the default full-screen one stays away.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary fallback={<p>confined fallback</p>}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByText('confined fallback')).toBeInTheDocument()
    // The default full-screen fallback (its "reload" button) must NOT be displayed.
    expect(screen.queryByRole('button', { name: /recharger/i })).not.toBeInTheDocument()
  })

  /**
   * The behaviour this boundary was MISSING. `componentDidCatch` wrote only to `console.error`,
   * so a render crash — the loudest failure a clinician can hit — was recorded nowhere and died
   * with the tab, while `globalErrors.ts` reported properly two files away.
   */
  it('reports a render crash through the telemetry seam, with its module and role', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const events: TelemetryEvent[] = []
    const off = onTelemetryEvent((e) => events.push(e))
    try {
      render(
        <ErrorBoundary module="prescription" userRole="Physician">
          <Boom />
        </ErrorBoundary>,
      )
    } finally {
      off()
    }
    const crash = events.filter((e) => e.code === 'error.boundary')
    expect(crash).toHaveLength(1)
    expect(crash[0].module).toBe('prescription')
    expect(crash[0].role).toBe('Physician')
  })

  /**
   * The promise, tested adversarially. Both halves matter: the message is the obvious leak, but
   * `name` is the one a "sanitizer" would wave through — `TraoreAwaNotFoundError` is alphanumeric
   * and short, so only a closed allowlist stops it.
   */
  it('never carries patient data out of a crash — neither the message nor the name', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const events: TelemetryEvent[] = []
    const off = onTelemetryEvent((e) => events.push(e))
    try {
      render(
        <ErrorBoundary module="patients" userRole="Physician">
          <BoomWithPhi />
        </ErrorBoundary>,
      )
    } finally {
      off()
    }
    const serialized = JSON.stringify(events)
    for (const token of ['Traoré', 'Traore', 'Awa', '2026-0042', 'not found']) {
      expect(serialized, `"${token}" leaked into telemetry`).not.toContain(token)
    }
    expect(events.find((e) => e.code === 'error.boundary')?.errorName).toBe('Other')
  })

  it('resets the boundary when `resetKey` changes (back to a healthy state)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { rerender } = render(
      <ErrorBoundary resetKey="a">
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    // New key (e.g. a tab switch) + a child that is healthy again → the content reappears.
    rerender(
      <ErrorBoundary resetKey="b">
        <p>normal content</p>
      </ErrorBoundary>,
    )
    expect(screen.getByText('normal content')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
