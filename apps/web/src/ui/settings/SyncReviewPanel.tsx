import { useCallback, useState } from 'react'
import { useLoadEffect } from '../common/useLoadEffect'
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { fetchReviewItems, dismissReviewItem, retryReviewItem } from '@/sync/push'
import { acknowledgeReviewItem } from '@/repo/outbox'
import type { KenelafiaDB } from '@/repo/db/schema'
import { isRetryableReviewReason, type SyncReviewItem } from '@kenelafia/api-contract'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { recordKindLabel } from '@/ui/common/recordKindLabel'
import { formatRecordedDay, formatTime } from '../agenda/agendaFormat'

/**
 * Dead-letter review: server-rejected changes needing a human decision. Queue is per site, not
 * device, so retry is a server-side replay. Offer retry only for {@link isRetryableReviewReason};
 * terminal reasons (e.g. append-only clinical) get dismiss only.
 */
export function SyncReviewPanel({
  siteId,
  db,
  onDismissed,
}: {
  siteId: string
  db: KenelafiaDB
  onDismissed: () => void
}) {
  const [items, setItems] = useState<SyncReviewItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const resp = await fetchReviewItems({ siteId })
      setItems(resp.items)
    } catch (err) {
      // Offline / unenrolled: still settle on an empty list so the panel shows the heading +
      // empty copy (or the error), never a permanent skeleton. Server conflicts appear when reachable.
      setItems([])
      setError(userFacingError(err, S.sync.error))
    } finally {
      setBusy(false)
    }
  }, [siteId])

  useLoadEffect(refresh)

  async function handleDismiss(changeId: string) {
    setBusy(true)
    setMessage(null)
    try {
      const resp = await dismissReviewItem(changeId, { siteId })
      if (resp.dismissed > 0) {
        await acknowledgeReviewItem(db, changeId)
        setMessage(S.sync.reviewDismissed(resp.dismissed))
        setItems((prev) => (prev ?? []).filter((i) => i.changeId !== changeId))
        onDismissed()
      }
    } catch (err) {
      setMessage(userFacingError(err, S.sync.error))
    } finally {
      setBusy(false)
    }
  }

  async function handleRetry(changeId: string) {
    setBusy(true)
    setMessage(null)
    try {
      const resp = await retryReviewItem(changeId, { siteId })
      if (resp.outcome === 'review') {
        // Still refused: keep listed, refresh the reason.
        setMessage(S.sync.reviewRetryBlocked)
        setItems((prev) =>
          (prev ?? []).map((i) =>
            i.changeId === changeId ? { ...i, reason: resp.reason ?? i.reason } : i,
          ),
        )
        return
      }
      // Applied or superseded: drop the local outbox copy.
      await acknowledgeReviewItem(db, changeId)
      setMessage(resp.outcome === 'applied' ? S.sync.reviewRetryApplied : S.sync.reviewRetrySkipped)
      setItems((prev) => (prev ?? []).filter((i) => i.changeId !== changeId))
      onDismissed()
    } catch (err) {
      setMessage(userFacingError(err, S.sync.error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-2">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <AlertTriangle size={16} className="shrink-0 text-warn" aria-hidden />
          {S.sync.review}
        </h3>
        <p className="mt-1 text-sm text-muted">{S.sync.reviewHint}</p>
      </div>

      {error ? <p className="text-sm text-alert">{error}</p> : null}
      {message ? (
        <p role="status" className="text-sm text-ink">
          {message}
        </p>
      ) : null}

      {items === null && !error ? (
        <ListSkeleton rows={2} />
      ) : items?.length === 0 ? (
        <p className="text-sm text-muted">{S.sync.reviewEmpty}</p>
      ) : items ? (
        <ul className="flex flex-col">
          {items.map((item) => (
            <li
              key={item.changeId}
              className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-semibold break-words text-ink">
                  {fmt(S.sync.reviewEntity, {
                    op: S.recordOps[item.op],
                    kind: recordKindLabel(item.entityType),
                  })}
                </p>
                <p className="text-ink">{S.sync.reviewReason(item.reason)}</p>
                {item.deviceLabel ? (
                  <p className="text-muted">{S.sync.reviewFrom(item.deviceLabel)}</p>
                ) : null}
                <p className="text-muted">
                  {fmt(S.sync.reviewAt, {
                    date: formatRecordedDay(item.createdAt),
                    time: formatTime(item.createdAt),
                  })}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1">
                {isRetryableReviewReason(item.reason) ? (
                  <Button onPress={() => void handleRetry(item.changeId)} isDisabled={busy}>
                    <RefreshCw size={16} aria-hidden />
                    {S.sync.reviewRetry}
                  </Button>
                ) : null}
                <Button
                  variant="quiet"
                  onPress={() => void handleDismiss(item.changeId)}
                  isDisabled={busy}
                >
                  <Trash2 size={16} aria-hidden />
                  {S.sync.reviewDismiss}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
