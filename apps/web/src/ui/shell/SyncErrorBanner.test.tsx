// @vitest-environment jsdom
/**
 * The sync banner's two actions: a lapsed person session is not something Retry can fix,
 * so it offers to confirm with the password (which locks the screen, whose unlock re-proves the
 * person) — and every other failure keeps Retry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { SyncErrorBanner } from './SyncErrorBanner'

function snapshot(lastError: string): SyncEngineSnapshot {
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
    lastError,
    lastAttachmentErrors: 0,
    divergence: null,
  }
}

afterEach(cleanup)

describe('SyncErrorBanner', () => {
  it.each(['auth.person_session_required', 'auth.reauthentication_required'])(
    'offers to confirm with the password, not to retry, when the person session lapsed (%s)',
    (code) => {
      const onRetry = vi.fn()
      const onReauthenticate = vi.fn()
      render(
        <SyncErrorBanner sync={snapshot(code)} onRetry={onRetry} onReauthenticate={onReauthenticate} />,
      )
      expect(screen.getByRole('alert')).toHaveTextContent(S.syncStatus.personSessionExpired)
      expect(screen.queryByRole('button', { name: S.syncStatus.retry })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: S.syncStatus.reauthenticate }))
      expect(onReauthenticate).toHaveBeenCalledOnce()
      expect(onRetry).not.toHaveBeenCalled()
    },
  )

  it('keeps Retry for any other failure', () => {
    const onRetry = vi.fn()
    render(
      <SyncErrorBanner sync={snapshot('sync_timeout')} onRetry={onRetry} onReauthenticate={vi.fn()} />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(S.syncStatus.timeoutError)
    expect(screen.queryByRole('button', { name: S.syncStatus.reauthenticate })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.syncStatus.retry }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('falls back to Retry when no lock is wired, rather than offering an action that does nothing', () => {
    render(<SyncErrorBanner sync={snapshot('auth.person_session_invalid')} onRetry={vi.fn()} />)
    expect(screen.getByRole('button', { name: S.syncStatus.retry })).toBeInTheDocument()
  })
})
