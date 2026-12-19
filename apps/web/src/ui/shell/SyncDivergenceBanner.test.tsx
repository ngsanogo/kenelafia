// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { ConfirmProvider } from '@/ui/common/ConfirmDialog'
import { SyncDivergenceBanner } from './SyncDivergenceBanner'
import { SyncErrorBanner } from './SyncErrorBanner'
import type { SyncEngineSnapshot } from '@/sync/engine'

function snap(over: Partial<SyncEngineSnapshot> = {}): SyncEngineSnapshot {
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
    ...over,
  }
}

afterEach(cleanup)

describe('SyncDivergenceBanner', () => {
  it('says nothing while the server is the one we know', () => {
    const { container } = render(<SyncDivergenceBanner sync={snap()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('names a restore as a restore, not as a generic failure', () => {
    render(<SyncDivergenceBanner sync={snap({ divergence: 'rollback' })} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/sauvegarde/i)
    expect(screen.getByRole('alert')).toHaveTextContent(/revenu en arrière/i)
  })

  it('names a reset server as a reset server', () => {
    render(<SyncDivergenceBanner sync={snap({ divergence: 'replaced' })} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/réinstallé|remis à zéro/i)
  })

  /**
   * The instinct of anyone facing a broken sync is to reinstall or clear site data. On a diverged
   * workstation that is the one action that destroys the only surviving copy. The banner must say
   * so, so the wording is asserted rather than left to whoever edits the bundle next.
   */
  it('tells the reader NOT to reinstall or clear the browser data', () => {
    render(<SyncDivergenceBanner sync={snap({ divergence: 'replaced' })} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(/ne réinstallez pas/i)
    expect(alert).toHaveTextContent(/n’effacez pas les données du navigateur/i)
  })

  /**
   * The mutual exclusion is the point, not decoration: `SyncErrorBanner` offers a Retry button, and
   * retrying is precisely what pushes this workstation's data at a server that never had it.
   */
  it('offers no action to someone who may not administer sync — nothing is safe to click', () => {
    render(<SyncDivergenceBanner sync={snap({ divergence: 'rollback' })} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers nothing for a server that is another one, even to who may administer sync', () => {
    render(<SyncDivergenceBanner sync={snap({ divergence: 'replaced' })} onResume={vi.fn()} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  describe('the way out of a restore, for who may administer sync', () => {
    function renderRollback(onResume: () => Promise<unknown>) {
      render(
        <ConfirmProvider>
          <SyncDivergenceBanner sync={snap({ divergence: 'rollback' })} onResume={onResume} />
        </ConfirmProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: S.syncStatus.divergenceResume }))
    }

    it('sends the data back once the confirmation is accepted', async () => {
      const onResume = vi.fn(async () => null)
      renderRollback(onResume)

      expect(screen.getByRole('dialog')).toHaveTextContent(S.syncStatus.divergenceResumeConfirm)
      fireEvent.click(screen.getByRole('button', { name: S.common.confirm }))

      await waitFor(() => expect(onResume).toHaveBeenCalledOnce())
    })

    it('sends nothing when the confirmation is cancelled', async () => {
      const onResume = vi.fn(async () => null)
      renderRollback(onResume)

      fireEvent.click(screen.getByRole('button', { name: S.common.cancel }))

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(onResume).not.toHaveBeenCalled()
    })

    it('says so when the server refused it', async () => {
      renderRollback(async () => {
        throw new Error('refused')
      })

      fireEvent.click(screen.getByRole('button', { name: S.common.confirm }))

      expect(await screen.findByText(S.syncStatus.divergenceResumeFailed)).toBeInTheDocument()
    })
  })

  it('and the error banner, which does offer Retry, is what it replaces', () => {
    // Same snapshot, both banners rendered as Workspace renders them: only one may speak.
    const diverged = snap({ divergence: 'rollback', lastError: 'auth.person_session_required' })
    render(
      <>
        <SyncDivergenceBanner sync={diverged} />
        {!diverged.divergence && <SyncErrorBanner sync={diverged} onRetry={() => {}} />}
      </>,
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
