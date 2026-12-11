import { useEffect, useState } from 'react'
import { WifiOff } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { NoteAction, NoteLine } from '../common/NoteAction'

/**
 * Dismissible note shown under the top bar while the browser is offline.
 *
 * The bar's own status (SyncStatusBadge) folds to a bare icon on a phone — easy to miss for a
 * clinician charting on a tablet — and `SyncErrorBanner` hides while offline (it is about sync
 * failures, not connectivity), so neither gives a narrow viewport an offline signal on its own.
 *
 * This banner makes the offline state visible without getting in the way of care: it is non-modal,
 * has no overlay, uses a polite `role="status"` (offline is an expected working state, not an error),
 * and can be dismissed. Dismissal lasts only for the current offline episode — reconnecting re-arms
 * it, so the next disconnection surfaces it again rather than staying silent after one dismissal.
 *
 * A standing notice, not a fault: a quiet note (the `info` well) whose icon carries the warn tone.
 * It is mutually exclusive with SyncErrorBanner by construction: that one shows only when online,
 * this one only when offline.
 */
export function OfflineBanner({ sync }: { sync: SyncEngineSnapshot }) {
  const online = sync.browserOnline
  const [dismissed, setDismissed] = useState(false)

  // Re-arm on each new offline episode: clearing the flag when connectivity returns means the next
  // disconnection shows the banner again, instead of it staying hidden after a single dismissal.
  useEffect(() => {
    if (online) setDismissed(false)
  }, [online])

  if (online || dismissed) return null

  return (
    <Alert tone="info" role="status" icon={<WifiOff size={16} className="text-warn" aria-hidden />}>
      <NoteLine
        action={
          <NoteAction onPress={() => setDismissed(true)}>{S.syncStatus.offlineBannerDismiss}</NoteAction>
        }
      >
        <span className="font-semibold">{S.syncStatus.offlineBannerTitle}.</span>{' '}
        {S.syncStatus.offlineBannerBody}
      </NoteLine>
    </Alert>
  )
}
