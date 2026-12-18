// @vitest-environment jsdom
/**
 * The note under the bar speaks only when the person must act. A lapsed person session is not
 * something Retry can fix, so it offers to confirm with the password (which locks the screen, whose
 * unlock re-proves the person). A fault the next cycle lifts has no note: the bar's status says it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { SyncErrorBanner } from './SyncErrorBanner'

function snapshot(lastError: string | null, lastAttachmentErrors = 0): SyncEngineSnapshot {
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
    lastAttachmentErrors,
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

  it.each(['sync_timeout', 'sync_partial', 'HTTP 503', 'storage.unavailable'])(
    'says nothing of a fault the next cycle lifts by itself (%s)',
    (code) => {
      const { container } = render(
        <SyncErrorBanner sync={snapshot(code)} onRetry={vi.fn()} onReauthenticate={vi.fn()} />,
      )
      expect(container).toBeEmptyDOMElement()
    },
  )

  it('says nothing of documents still to transfer: the record is synced, they follow', () => {
    const { container } = render(<SyncErrorBanner sync={snapshot(null, 6)} onRetry={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ['auth.user_deactivated', S.syncStatus.accountDeactivated],
    ['auth.user_access_ended', S.syncStatus.accountAccessEnded],
    ['auth.account_inactive', S.syncStatus.accountInactive],
  ])('names a closed account, with no Retry that could not reopen it (%s)', (code, sentence) => {
    render(<SyncErrorBanner sync={snapshot(code)} onRetry={vi.fn()} onReauthenticate={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent(sentence)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('falls back to Retry when no lock is wired, rather than offering an action that does nothing', () => {
    render(<SyncErrorBanner sync={snapshot('auth.person_session_invalid')} onRetry={vi.fn()} />)
    expect(screen.getByRole('button', { name: S.syncStatus.retry })).toBeInTheDocument()
  })
})
