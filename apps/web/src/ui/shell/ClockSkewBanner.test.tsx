// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { ClockSkewBanner } from './ClockSkewBanner'

function snapshot(clockSkewMs: number | null): SyncEngineSnapshot {
  return {
    browserOnline: true,
    serverReachability: 'up',
    live: true,
    enrolled: true,
    pendingCount: 0,
    reviewCount: 0,
    siteReviewCount: 0,
    phase: 'idle',
    lastSuccessAt: null,
    lastError: null,
    lastAttachmentErrors: 0,
    divergence: null,
    clockSkewMs,
  }
}

describe('ClockSkewBanner (OFF-08, SA-16)', () => {
  afterEach(() => cleanup())

  it('says a clock two hours behind, in minutes, and what to fix', () => {
    render(<ClockSkewBanner sync={snapshot(-2 * 3_600_000)} />)
    expect(screen.getByRole('status')).toHaveTextContent('120 min de retard')
    expect(screen.getByRole('status')).toHaveTextContent('Corrigez la date et l’heure')
  })

  it('says a clock ahead as ahead', () => {
    render(<ClockSkewBanner sync={snapshot(10 * 60_000)} />)
    expect(screen.getByRole('status')).toHaveTextContent('10 min d’avance')
  })

  it('stays silent within five minutes and before any measure', () => {
    render(<ClockSkewBanner sync={snapshot(4 * 60_000)} />)
    render(<ClockSkewBanner sync={snapshot(null)} />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
