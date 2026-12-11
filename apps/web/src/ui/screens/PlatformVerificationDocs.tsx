import { useCallback, useRef, useState } from 'react'
import { AlertTriangle, CircleCheck, Clock, Download, Upload } from 'lucide-react'
import type { VerificationDocumentSummary } from '@kenelafia/api-contract'
import {
  Alert,
  Button,
  SectionHeading,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { sha256HexBytes } from '@/core/keyvault'
import { useLoadable } from '../common/useLoadable'
import { ListSkeleton } from '../common/ListSkeleton'
import { verificationFileProblem, verificationKindLabel } from '../settings/verificationDocumentFile'
import {
  beginPlatformVerificationUpload,
  completePlatformVerificationUpload,
  downloadPlatformVerificationDocument,
  listPlatformVerificationDocuments,
  PlatformHttpError,
} from '@/api/platform'

/**
 * Operator review of a facility's justificatifs: list, download, and
 * optionally attach a scan received outside the app before clicking Verify.
 *
 * A failed list read is an alert, never "no document ready" — the operator decides whether a
 * practice may open its public page on what this list says. An expired operator session leaves
 * through `onSessionExpired`, as the console's own list does.
 */
export function PlatformVerificationDocs({
  siteId,
  verified,
  onChanged,
  onSessionExpired,
}: {
  siteId: string
  verified: boolean
  onChanged: () => void
  onSessionExpired: () => void
}) {
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const loadDocuments = useCallback(async (): Promise<VerificationDocumentSummary[]> => {
    try {
      return (await listPlatformVerificationDocuments(siteId)).documents
    } catch (err) {
      if (err instanceof PlatformHttpError && err.status === 401) onSessionExpired()
      throw err
    }
  }, [siteId, onSessionExpired])
  const {
    data: documents,
    loadError,
    reload,
  } = useLoadable(loadDocuments, {
    fallbackMessage: S.platform.console.documentsListError,
    describeError: describeListError,
  })

  async function onPick(fileList: FileList | null) {
    const file = fileList?.[0]
    if (!file || verified) return
    const problem = verificationFileProblem(file)
    if (problem) {
      setActionError(problem)
      if (inputRef.current) inputRef.current.value = ''
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      const bytes = await file.arrayBuffer()
      const sha256 = await sha256HexBytes(bytes)
      const began = await beginPlatformVerificationUpload(siteId, {
        kind: 'other',
        fileName: file.name,
        sha256,
        size: file.size,
        contentType: file.type,
      })
      const put = await fetch(began.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      })
      if (!put.ok) throw new Error('put_failed')
      await completePlatformVerificationUpload(siteId, began.documentId, sha256)
      await reload()
      onChanged()
    } catch {
      setActionError(S.booking.verificationError)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function onDownload(documentId: string) {
    setBusy(true)
    setActionError(null)
    try {
      const res = await downloadPlatformVerificationDocument(siteId, documentId)
      window.open(res.downloadUrl, '_blank', 'noopener,noreferrer')
    } catch {
      setActionError(S.platform.console.documentsDownloadError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        level="h3"
        title={S.platform.console.documentsTitle}
        description={S.platform.console.documentsHint}
      />
      {actionError ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {actionError}
        </Alert>
      ) : null}
      {loadError ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {loadError}
        </Alert>
      ) : documents == null ? (
        <ListSkeleton rows={2} />
      ) : documents.length === 0 ? (
        <p className="text-muted">{S.platform.console.documentsNone}</p>
      ) : (
        <Table caption={S.platform.console.documentsTitle} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.platform.console.documentsColFile}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.platform.console.documentsColKind}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.platform.console.colStatus}
              </th>
              <th scope="col" className={TH_CLASS}>
                <span className="sr-only">{S.platform.console.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {documents.map((doc) => (
              <tr key={doc.documentId} className={TR_CLASS}>
                <td className={`${TD_CLASS} text-ink`}>{doc.fileName}</td>
                <td className={TD_CLASS}>{verificationKindLabel(doc.kind)}</td>
                <td className={TD_CLASS}>
                  {doc.status === 'ready' ? (
                    <span className="inline-flex items-center gap-1">
                      <CircleCheck size={16} className="shrink-0 text-ok" aria-hidden />
                      {S.booking.verificationReady}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <Clock size={16} className="shrink-0 text-warn" aria-hidden />
                      {S.booking.verificationPending}
                    </span>
                  )}
                </td>
                <td className={`${TD_CLASS} text-right`}>
                  {doc.status === 'ready' ? (
                    <Button
                      variant="quiet"
                      isDisabled={busy}
                      onPress={() => void onDownload(doc.documentId)}
                    >
                      <Download size={16} aria-hidden />
                      {S.platform.console.documentsDownload}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!verified ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button isDisabled={busy} onPress={() => inputRef.current?.click()}>
            <Upload size={16} aria-hidden />
            {S.platform.console.documentsUpload}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            aria-label={S.platform.console.documentsUpload}
            className="sr-only"
            onChange={(e) => void onPick(e.target.files)}
          />
          {documents ? (
            <p className="text-muted">
              {fmt(S.platform.console.documentsReady, {
                count: String(documents.filter((d) => d.status === 'ready').length),
              })}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function describeListError(err: unknown): string {
  if (err instanceof PlatformHttpError && err.status === 401) return S.platform.console.sessionExpired
  return S.platform.console.documentsListError
}
