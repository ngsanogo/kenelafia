// @vitest-environment jsdom
/**
 * Operator verification documents: failed list must not look like "none ready"; 401 must hand
 * off to the console for logout.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { VerificationDocumentSummary } from '@kenelafia/api-contract'
import { S } from '@/i18n'

const api = vi.hoisted(() => ({
  listPlatformVerificationDocuments: vi.fn(),
  beginPlatformVerificationUpload: vi.fn(),
  completePlatformVerificationUpload: vi.fn(),
  downloadPlatformVerificationDocument: vi.fn(),
}))
vi.mock('@/api/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/platform')>()),
  ...api,
}))
const { PlatformHttpError } = await import('@/api/platform')
const { PlatformVerificationDocs } = await import('./PlatformVerificationDocs')

const ready = {
  documentId: 'doc-1',
  kind: 'professional_order',
  fileName: 'ordre.pdf',
  status: 'ready',
} as VerificationDocumentSummary

function renderDocs(onSessionExpired = vi.fn()) {
  render(
    <PlatformVerificationDocs
      siteId="s1"
      verified={false}
      onChanged={() => undefined}
      onSessionExpired={onSessionExpired}
    />,
  )
  return onSessionExpired
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PlatformVerificationDocs', () => {
  it('says the list could not be read instead of "no document ready"', async () => {
    api.listPlatformVerificationDocuments.mockRejectedValue(new PlatformHttpError(503, 'request_failed'))
    renderDocs()
    expect(await screen.findByText(S.platform.console.documentsListError)).toBeInTheDocument()
    expect(screen.queryByText(S.platform.console.documentsNone)).toBeNull()
  })

  it('hands an expired operator session to the console', async () => {
    api.listPlatformVerificationDocuments.mockRejectedValue(new PlatformHttpError(401, 'auth.required'))
    const onSessionExpired = renderDocs()
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
    expect(await screen.findByText(S.platform.console.sessionExpired)).toBeInTheDocument()
  })

  it('lists a ready document with its kind and counts it', async () => {
    api.listPlatformVerificationDocuments.mockResolvedValue({ documents: [ready] })
    renderDocs()
    expect(await screen.findByText('ordre.pdf')).toBeInTheDocument()
    expect(screen.getByText(new RegExp(S.booking.verificationKindOrder))).toBeInTheDocument()
  })

  it('says a download failed with its own sentence', async () => {
    api.listPlatformVerificationDocuments.mockResolvedValue({ documents: [ready] })
    api.downloadPlatformVerificationDocument.mockRejectedValue(new Error('network'))
    renderDocs()
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.documentsDownload }))
    expect(await screen.findByText(S.platform.console.documentsDownloadError)).toBeInTheDocument()
  })

  it('refuses a format the desk does not accept before reading it', async () => {
    api.listPlatformVerificationDocuments.mockResolvedValue({ documents: [] })
    renderDocs()
    await screen.findByText(S.platform.console.documentsNone)
    fireEvent.change(screen.getByLabelText(S.platform.console.documentsUpload), {
      target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] },
    })
    expect(await screen.findByText(S.booking.verificationTypeError)).toBeInTheDocument()
    expect(api.beginPlatformVerificationUpload).not.toHaveBeenCalled()
  })
})
