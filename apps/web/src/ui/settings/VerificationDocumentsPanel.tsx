import { useCallback, useRef, useState } from 'react'
import { AlertTriangle, CircleCheck, Clock, Trash2, Upload } from 'lucide-react'
import type { VerificationDocumentKind, VerificationDocumentSummary } from '@kenelafia/api-contract'
import { stripImageMetadata } from '@kenelafia/domain/attachmentSanitize'
import {
  Alert,
  Button,
  Card,
  IconButton,
  NativeSelect,
  Table,
  TD_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import { sha256HexBytes } from '@/core/keyvault'
import { useLoadable } from '../common/useLoadable'
import { ListSkeleton } from '../common/ListSkeleton'
import {
  beginFacilityVerificationUpload,
  completeFacilityVerificationUpload,
  deleteFacilityVerificationDocument,
  FacilityHttpError,
  listFacilityVerificationDocuments,
} from '@/api/facility'
import { verificationFileProblem, verificationKindLabel } from './verificationDocumentFile'

async function putBytes(uploadUrl: string, bytes: ArrayBuffer, contentType: string): Promise<void> {
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: bytes,
  })
  if (!res.ok) throw new Error(`upload_${res.status}`)
}

/** A failed list read names its cause: a role the server does not recognise is not a network fault. */
function describeListError(err: unknown): string {
  if (err instanceof FacilityHttpError && err.code === 'auth.role_required') {
    return S.booking.verificationListForbidden
  }
  return S.booking.verificationListError
}

/**
 * Deposit justificatifs while the practice is unverified.
 * Shown next to the booking link so the desk knows what still blocks the public page, and on the
 * home screen of the clinicians who answer for the practice.
 *
 * Three states the list never confuses: a failed read is an alert, never "no document"; an
 * upload refused, a removal refused and a list that could not be read each say which one it was.
 */
export function VerificationDocumentsPanel({ siteId, verified }: { siteId: string; verified: boolean }) {
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [kind, setKind] = useState<VerificationDocumentKind>('practice_authorization')
  const inputRef = useRef<HTMLInputElement>(null)

  const loadDocuments = useCallback(
    async (): Promise<VerificationDocumentSummary[]> =>
      (await listFacilityVerificationDocuments(siteId)).documents,
    [siteId],
  )
  const {
    data: documents,
    loadError,
    reload,
  } = useLoadable(loadDocuments, {
    describeError: describeListError,
  })

  async function onPick(fileList: FileList | null) {
    const file = fileList?.[0]
    if (!file) return
    const problem = verificationFileProblem(file)
    if (problem) {
      setActionError(problem)
      if (inputRef.current) inputRef.current.value = ''
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      // Same intake hygiene as clinical attachments: strip EXIF/XMP before hash + upload.
      const bytes = stripImageMetadata(await file.arrayBuffer(), file.type)
      const sha256 = await sha256HexBytes(bytes)
      const began = await beginFacilityVerificationUpload(siteId, {
        kind,
        fileName: file.name,
        sha256,
        size: bytes.byteLength,
        contentType: file.type,
      })
      await putBytes(began.uploadUrl, bytes, file.type)
      await completeFacilityVerificationUpload(siteId, began.documentId, sha256)
      await reload()
    } catch {
      setActionError(S.booking.verificationError)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function onDelete(documentId: string) {
    setBusy(true)
    setActionError(null)
    try {
      await deleteFacilityVerificationDocument(siteId, documentId)
      await reload()
    } catch {
      setActionError(S.booking.verificationDeleteError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.booking.verificationTitle} description={S.booking.verificationHint}>
      <div className="flex flex-col gap-4">
        {verified ? (
          <Alert tone="success" icon={<CircleCheck size={16} aria-hidden />}>
            {S.booking.verificationVerified}
          </Alert>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <NativeSelect
              label={S.booking.verificationKindLabel}
              value={kind}
              disabled={busy}
              onChange={(e) => setKind(e.target.value as VerificationDocumentKind)}
            >
              <option value="practice_authorization">{S.booking.verificationKindAuthorization}</option>
              <option value="professional_order">{S.booking.verificationKindOrder}</option>
              <option value="other">{S.booking.verificationKindOther}</option>
            </NativeSelect>
            <Button isPending={busy} isDisabled={busy} onPress={() => inputRef.current?.click()}>
              <Upload size={16} aria-hidden />
              {busy ? S.booking.verificationUploading : S.booking.verificationUpload}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              aria-label={S.booking.verificationUpload}
              className="sr-only"
              onChange={(e) => void onPick(e.target.files)}
            />
          </div>
        )}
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
          <p className="text-sm text-muted">{S.booking.verificationEmpty}</p>
        ) : (
          <Table caption={S.booking.verificationTitle} captionHidden>
            <tbody>
              {documents.map((doc) => (
                <tr key={doc.documentId} className={TR_CLASS}>
                  <td className={TD_CLASS}>
                    <p className="font-medium break-words text-ink">{doc.fileName}</p>
                    <p className="text-muted">{verificationKindLabel(doc.kind)}</p>
                  </td>
                  <td className={TD_CLASS}>
                    <span className="inline-flex items-center gap-1 text-ink">
                      {doc.status === 'ready' ? (
                        <CircleCheck size={16} aria-hidden className="shrink-0" />
                      ) : (
                        <Clock size={16} aria-hidden className="shrink-0" />
                      )}
                      {doc.status === 'ready'
                        ? S.booking.verificationReady
                        : S.booking.verificationPending}
                    </span>
                  </td>
                  <td className={`${TD_CLASS} text-right`}>
                    {!verified && doc.status === 'pending' ? (
                      <IconButton
                        label={S.booking.verificationDelete}
                        isDisabled={busy}
                        onPress={() => void onDelete(doc.documentId)}
                      >
                        <Trash2 size={16} aria-hidden />
                      </IconButton>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </Card>
  )
}
