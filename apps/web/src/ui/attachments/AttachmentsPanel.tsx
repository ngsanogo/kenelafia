import { useRef, useState } from 'react'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { Paperclip, Upload, Image as ImageIcon, FileText, Download, Trash2 } from 'lucide-react'
import {
  FIELD_CLASS,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
  Button,
  Card,
  IconButton,
  Table,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Attachment, AttachmentCategory } from '@kenelafia/domain/entities'
import {
  ACCEPTED_ATTACHMENT_TYPES,
  addAttachment,
  AttachmentTooLargeError,
  deleteAttachment,
  EmptyAttachmentError,
  getAttachmentBlob,
  UnsupportedAttachmentTypeError,
} from '@/repo/attachments'
import { userFacingError } from '@/ui/common/errorMessage'
import { safePreviewType } from '@/repo/attachmentPreview'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { DoneNote, ROW_ACTION_CLASS } from '@/ui/patient/registerParts'

/**
 * SSOT for document attachments UI. Shared by the patient record tab and the consultation
 * screen — one presentation for upload, open, download and delete: the files are a register, one
 * line per file, with its kind, size, day and where it is stored.
 */
export function AttachmentsPanel({
  rt,
  session,
  patientId,
  encounterId,
  subtitle,
  listAttachments,
  defaultCategory = 'other',
}: {
  rt: AppRuntime
  session: Session
  patientId: string
  /** When set, new uploads are linked to this encounter and the list is encounter-scoped. */
  encounterId?: string
  subtitle?: string
  /** Pre-selects the category on upload (e.g. `'imaging'` on the radiology report form). */
  defaultCategory?: AttachmentCategory
  /** Memoised by the caller (`useCallback`): its identity is the list's source (patient, encounter). */
  listAttachments: () => Promise<Attachment[]>
}) {
  // The upload card stays usable while the list is unreadable, so a reload after an upload is
  // reachable during a failure — the hook keeps the alert up until a read succeeds.
  const { data: rows, loadError, reload } = useLoadable(listAttachments)
  // A sync uploads or downloads the bytes and brings a colleague's documents: the list follows.
  useRefreshOnSyncApplied(reload)
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [category, setCategory] = useState<AttachmentCategory>(defaultCategory)
  const [title, setTitle] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const canWrite = sessionCan(session, 'clinical:write')

  function mapError(e: unknown): string {
    if (e instanceof AttachmentTooLargeError) return S.attachments.errTooLarge
    if (e instanceof UnsupportedAttachmentTypeError) return S.attachments.errUnsupported
    if (e instanceof EmptyAttachmentError) return S.attachments.errEmpty
    return userFacingError(e)
  }

  async function onPickFile(file: File) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const bytes = await file.arrayBuffer()
      await addAttachment(
        rt.db,
        rt.repos,
        {
          patientId,
          encounterId,
          title: title.trim() || undefined,
          category,
          contentType: file.type,
          fileName: file.name,
          bytes,
        },
        session.ctx,
      )
      setTitle('')
      setNotice(S.attachments.added)
      await reload()
    } catch (e) {
      setError(mapError(e))
    }
    setBusy(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  async function openAttachment(att: Attachment) {
    const blob = await getAttachmentBlob(rt.db, att.id, rt.keyProvider, rt.readGuard)
    if (!blob) {
      setError(S.attachments.blobMissing)
      return
    }
    // Rebuild the Blob with a type we vouch for. A `blob:` URL inherits THIS origin, so a stored
    // `text/html` would execute with access to IndexedDB, the DEK and the authenticated API — and
    // the stored type came from whoever uploaded the file. See `safePreviewType`.
    const url = URL.createObjectURL(new Blob([blob], { type: safePreviewType(blob.type) }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  async function downloadAttachment(att: Attachment) {
    const blob = await getAttachmentBlob(rt.db, att.id, rt.keyProvider, rt.readGuard)
    if (!blob) {
      setError(S.attachments.blobMissing)
      return
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = att.fileName ?? att.title
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  async function removeAttachment(att: Attachment) {
    if (!(await confirm({ message: S.attachments.deleteConfirm, danger: true }))) return
    setBusy(true)
    setError(null)
    try {
      await deleteAttachment(rt.db, rt.repos, att.id, 'manual deletion', session.ctx)
      await reload()
    } catch (e) {
      setError(mapError(e))
    }
    setBusy(false)
  }

  return (
    <Card
      title={S.attachments.title}
      icon={<Paperclip size={16} />}
      description={subtitle ?? S.attachments.subtitle}
      bodyClassName="flex flex-col gap-4"
    >
      {canWrite ? (
        <section className="flex max-w-2xl flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">{S.attachments.add}</h3>
          <div className="grid gap-2 sm:grid-cols-3">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as AttachmentCategory)}
              aria-label={S.attachments.category}
              className={FIELD_CLASS}
            >
              {(Object.keys(S.attachments.categories) as AttachmentCategory[]).map((c) => (
                <option key={c} value={c}>
                  {S.attachments.categories[c]}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={S.attachments.titlePlaceholder}
              aria-label={S.attachments.titleLabel}
              className={`${FIELD_CLASS} sm:col-span-2`}
            />
          </div>
          <input
            ref={fileRef}
            type="file"
            accept={ACCEPTED_ATTACHMENT_TYPES.join(',')}
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onPickFile(f)
            }}
            className="block w-full text-sm text-muted file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-md file:border-0 file:bg-fill file:px-4 file:text-sm file:font-medium file:text-ink hover:file:bg-fill-strong"
          />
          <p className="flex items-center gap-2 text-sm text-muted">
            <Upload size={16} aria-hidden className="shrink-0" /> {S.attachments.addHint}
          </p>
        </section>
      ) : null}

      {notice ? <DoneNote>{notice}</DoneNote> : null}
      {error ? (
        <p role="alert" className="text-sm text-alert">
          {error}
        </p>
      ) : null}

      {loadError ? (
        <LoadErrorCard message={loadError} onRetry={() => void reload()} />
      ) : rows == null ? (
        <ListSkeleton rows={3} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{S.attachments.empty}</p>
      ) : (
        <Table caption={S.attachments.title} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.attachments.titleLabel}</th>
              <th className={TH_CLASS}>{S.attachments.category}</th>
              <th className={`${TH_CLASS} text-right`}>{S.attachments.colSize}</th>
              <th className={TH_CLASS}>{S.common.columnDate}</th>
              <th className={TH_CLASS}>{S.attachments.colStorage}</th>
              <th className={TH_CLASS}>
                <span className="sr-only">{S.common.columnActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((att) => (
              <tr key={att.id} className={TR_CLASS}>
                <td className={TD_CLASS}>
                  <span className="inline-flex items-baseline gap-2">
                    {att.contentType.startsWith('image/') ? (
                      <ImageIcon size={16} aria-hidden className="shrink-0 self-center text-muted" />
                    ) : (
                      <FileText size={16} aria-hidden className="shrink-0 self-center text-muted" />
                    )}
                    <span className="min-w-0 font-medium text-ink">{att.title}</span>
                  </span>
                </td>
                <td className={`${TD_CLASS} text-muted`}>{S.attachments.categories[att.category]}</td>
                <td className={`${TD_CLASS} whitespace-nowrap text-right tabular-nums text-muted`}>
                  {formatBytes(att.size)}
                </td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {formatRecordedDate(att.updatedAt)}
                </td>
                <td className={`${TD_CLASS} text-muted`}>
                  {att.uploadStatus ? S.attachments.syncStatus[att.uploadStatus] : ''}
                </td>
                <td className={`${TD_CLASS} text-right`}>
                  <span className="inline-flex items-center justify-end gap-1">
                    <Button
                      variant="quiet"
                      className={ROW_ACTION_CLASS}
                      onPress={() => void openAttachment(att)}
                    >
                      {S.attachments.open}
                    </Button>
                    <IconButton
                      className="-my-2"
                      label={S.attachments.download}
                      onPress={() => void downloadAttachment(att)}
                    >
                      <Download size={16} aria-hidden />
                    </IconButton>
                    {canWrite ? (
                      <IconButton
                        className="-my-2"
                        label={S.attachments.delete}
                        onPress={() => void removeAttachment(att)}
                        isDisabled={busy}
                      >
                        <Trash2 size={16} aria-hidden className="text-alert" />
                      </IconButton>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  )
}

/** Human-readable size (KB/MB) — frugal display. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
