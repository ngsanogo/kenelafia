import { AlertTriangle } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { syncReviewQueueTotal } from '@/sync/engine'
import { NoteAction, NoteLine } from '../common/NoteAction'

/**
 * Surfaces the site-wide dead-letter queue, where the header chip alone is easy to miss.
 *
 * The count merges the local outbox (`reviewCount`) with the server's `sync_review` table
 * (`siteReviewCount`): another workstation's refused change still needs an administrator here, but
 * this device would show a green badge if only the local counter drove the UI.
 *
 * No Retry — review items need a human decision in Settings, same as {@link SyncDivergenceBanner}.
 */
export function SyncReviewBanner({
  sync,
  onOpenReview,
}: {
  sync: SyncEngineSnapshot
  onOpenReview: () => void
}) {
  if (sync.divergence) return null
  if (!sync.enrolled) return null

  const total = syncReviewQueueTotal(sync)
  if (total <= 0) return null

  return (
    <Alert tone="warn" role="alert" icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}>
      <NoteLine
        action={<NoteAction onPress={onOpenReview}>{S.syncStatus.reviewBannerAction}</NoteAction>}
      >
        <span className="font-semibold">{S.syncStatus.reviewBannerTitle(total)}.</span>{' '}
        {S.syncStatus.reviewBannerBody}
      </NoteLine>
    </Alert>
  )
}
