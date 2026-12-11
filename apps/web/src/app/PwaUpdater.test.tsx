// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'

const h = vi.hoisted(() => ({
  needRefresh: false,
  dirty: false,
  setNeedRefreshSpy: vi.fn<(value: boolean) => void>(),
  updateSpy: vi.fn<(reloadPage?: boolean) => Promise<void>>(),
  confirmSpy: vi.fn<(options: { message: string; danger?: boolean }) => Promise<boolean>>(),
  // Accept the real helper's getRegistrations argument (vi.fn() defaults to 0 params).
  dropLegacySpy: vi.fn(async (_getRegistrations?: unknown) => undefined),
  onRegisteredSW: undefined as
    ((swUrl: string, registration: { update: () => Promise<void> } | undefined) => void) | undefined,
}))

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options?: {
    onRegisteredSW?: (swUrl: string, registration: { update: () => Promise<void> } | undefined) => void
  }) => {
    h.onRegisteredSW = options?.onRegisteredSW
    return {
      needRefresh: [h.needRefresh, h.setNeedRefreshSpy] as const,
      updateServiceWorker: h.updateSpy,
    }
  },
}))

vi.mock('@/app/dropLegacyRootServiceWorkers', () => ({
  dropLegacyRootServiceWorkers: (getRegistrations: () => Promise<unknown>) =>
    h.dropLegacySpy(getRegistrations),
}))

vi.mock('@/app/unsaved', () => ({
  useUnsavedConsultation: () => ({ dirty: h.dirty }),
}))

vi.mock('@/ui/common/ConfirmDialog', () => ({
  useConfirm: () => h.confirmSpy,
}))

const { PwaUpdater } = await import('./PwaUpdater')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const updateButton = () => screen.getByRole('button', { name: S.pwa.update })
const laterButton = () => screen.getByRole('button', { name: S.common.later })

beforeEach(() => {
  h.needRefresh = false
  h.dirty = false
  h.setNeedRefreshSpy.mockReset()
  h.updateSpy.mockReset()
  h.updateSpy.mockResolvedValue(undefined)
  h.confirmSpy.mockReset()
  h.dropLegacySpy.mockReset()
  h.dropLegacySpy.mockResolvedValue(undefined)
  h.onRegisteredSW = undefined
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('PwaUpdater', () => {
  it('drops legacy root-scoped workers when the clinical worker registers', () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistrations: vi.fn(async () => []) },
    })
    render(<PwaUpdater />)
    expect(h.onRegisteredSW).toEqual(expect.any(Function))
    h.onRegisteredSW?.('/sw.js', undefined)
    expect(h.dropLegacySpy).toHaveBeenCalledTimes(1)
  })

  it('renders nothing while no new version is waiting', () => {
    const { container } = render(<PwaUpdater />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the update-ready message and both actions once a version is waiting', () => {
    h.needRefresh = true
    render(<PwaUpdater />)
    expect(screen.getByRole('status')).toHaveTextContent(S.pwa.updateReady)
    expect(updateButton()).toBeInTheDocument()
    expect(laterButton()).toBeInTheDocument()
  })

  it('dismisses the banner via "later" by clearing needRefresh to false', () => {
    h.needRefresh = true
    render(<PwaUpdater />)
    fireEvent.click(laterButton())
    expect(h.setNeedRefreshSpy).toHaveBeenCalledWith(false)
    expect(h.updateSpy).not.toHaveBeenCalled()
  })

  it('applies the update immediately without confirming when nothing is unsaved', async () => {
    h.needRefresh = true
    render(<PwaUpdater />)
    fireEvent.click(updateButton())
    await flush()
    expect(h.confirmSpy).not.toHaveBeenCalled()
    expect(h.updateSpy).toHaveBeenCalledWith(true)
  })

  it('does NOT apply the update when a consultation is unsaved and the clinician declines', async () => {
    h.needRefresh = true
    h.dirty = true
    h.confirmSpy.mockResolvedValue(false)
    render(<PwaUpdater />)
    fireEvent.click(updateButton())
    await flush()
    expect(h.updateSpy).not.toHaveBeenCalled()
  })

  it('applies the update when unsaved data exists but the clinician confirms', async () => {
    h.needRefresh = true
    h.dirty = true
    h.confirmSpy.mockResolvedValue(true)
    render(<PwaUpdater />)
    fireEvent.click(updateButton())
    await waitFor(() => expect(h.updateSpy).toHaveBeenCalledWith(true))
  })
})
