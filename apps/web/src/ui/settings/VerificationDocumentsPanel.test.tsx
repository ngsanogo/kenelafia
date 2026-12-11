// @vitest-environment jsdom
/**
 * Verification documents panel. Sabotage: empty list on failed read; skip size check; reuse upload
 * copy for a failed removal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import {
  MAX_VERIFICATION_DOCUMENT_BYTES,
  type VerificationDocumentSummary,
} from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'

const api = vi.hoisted(() => ({
  listFacilityVerificationDocuments: vi.fn(),
  beginFacilityVerificationUpload: vi.fn(),
  completeFacilityVerificationUpload: vi.fn(),
  deleteFacilityVerificationDocument: vi.fn(),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  ...api,
}))
const { FacilityHttpError } = await import('@/api/facility')
const { VerificationDocumentsPanel } = await import('./VerificationDocumentsPanel')

const pending: VerificationDocumentSummary = {
  documentId: 'doc-1',
  kind: 'practice_authorization',
  fileName: 'autorisation.pdf',
  status: 'pending',
} as VerificationDocumentSummary

function pick(file: File) {
  fireEvent.change(screen.getByLabelText(S.booking.verificationUpload), {
    target: { files: [file] },
  })
}

beforeEach(() => {
  api.listFacilityVerificationDocuments.mockResolvedValue({ documents: [] })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('VerificationDocumentsPanel', () => {
  it('says the list could not be read instead of saying there is no document', async () => {
    api.listFacilityVerificationDocuments.mockRejectedValue(new FacilityHttpError(503, 'request_failed'))
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    expect(await screen.findByText(S.booking.verificationListError)).toBeInTheDocument()
    expect(screen.queryByText(S.booking.verificationEmpty)).toBeNull()
  })

  it('names a role the server refuses, apart from a network fault', async () => {
    api.listFacilityVerificationDocuments.mockRejectedValue(
      new FacilityHttpError(403, 'auth.role_required'),
    )
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    expect(await screen.findByText(S.booking.verificationListForbidden)).toBeInTheDocument()
  })

  it('labels the kind selector as a kind, not as one of its options', async () => {
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    expect(await screen.findByText(S.booking.verificationEmpty)).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: S.booking.verificationKindLabel })).toBeInTheDocument()
  })

  it('refuses an oversized file before reading it', async () => {
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    await screen.findByText(S.booking.verificationEmpty)
    const big = new File(['%PDF'], 'scan.pdf', { type: 'application/pdf' })
    Object.defineProperty(big, 'size', { value: MAX_VERIFICATION_DOCUMENT_BYTES + 1 })
    const read = vi.spyOn(big, 'arrayBuffer')
    pick(big)
    expect(
      await screen.findByText(
        fmt(S.booking.verificationTooLarge, {
          max: String(Math.floor(MAX_VERIFICATION_DOCUMENT_BYTES / (1024 * 1024))),
        }),
      ),
    ).toBeInTheDocument()
    expect(read).not.toHaveBeenCalled()
    expect(api.beginFacilityVerificationUpload).not.toHaveBeenCalled()
  })

  it('refuses a format the desk does not accept', async () => {
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    await screen.findByText(S.booking.verificationEmpty)
    pick(new File(['x'], 'notes.txt', { type: 'text/plain' }))
    expect(await screen.findByText(S.booking.verificationTypeError)).toBeInTheDocument()
  })

  it('says a removal failed with its own sentence, and keeps the list', async () => {
    api.listFacilityVerificationDocuments.mockResolvedValue({ documents: [pending] })
    api.deleteFacilityVerificationDocument.mockRejectedValue(new Error('network'))
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    fireEvent.click(await screen.findByRole('button', { name: S.booking.verificationDelete }))
    expect(await screen.findByText(S.booking.verificationDeleteError)).toBeInTheDocument()
    expect(screen.queryByText(S.booking.verificationError)).toBeNull()
    expect(screen.getByText('autorisation.pdf')).toBeInTheDocument()
  })

  it('uploads an accepted file and lists it after the upload', async () => {
    api.beginFacilityVerificationUpload.mockResolvedValue({
      documentId: 'doc-1',
      uploadUrl: 'https://objects.example/put',
    })
    api.completeFacilityVerificationUpload.mockResolvedValue({})
    const put = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
    render(<VerificationDocumentsPanel siteId="s1" verified={false} />)
    await screen.findByText(S.booking.verificationEmpty)
    api.listFacilityVerificationDocuments.mockResolvedValue({ documents: [pending] })
    pick(new File(['%PDF-1.7'], 'autorisation.pdf', { type: 'application/pdf' }))
    expect(await screen.findByText('autorisation.pdf')).toBeInTheDocument()
    await waitFor(() =>
      expect(api.completeFacilityVerificationUpload).toHaveBeenCalledWith(
        's1',
        'doc-1',
        expect.stringMatching(/^[0-9a-f]{64}$/),
      ),
    )
    put.mockRestore()
  })
})
