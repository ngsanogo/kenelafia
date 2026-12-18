import { AlertTriangle, Lock, RefreshCw } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import {
  isPersonSessionSyncError,
  syncFaultNeedsAction,
  userFacingSyncError,
} from '../common/syncErrorMessage'
import { NoteAction, NoteLine } from '../common/NoteAction'

/**
 * The note under the bar when sync stopped on something the person must do: confirm the password,
 * or see the administrator. A fault the next cycle lifts by itself (a slow network, a send that
 * did not all land, a document still to transfer) has no note: the bar's status says it.
 *
 * A lapsed person session is not a failure a retry can fix, so when the caller can lock
 * the screen the note offers that: the unlock prompt re-proves the password, which mints a
 * fresh session and lets sync resume.
 */
export function SyncErrorBanner({
  sync,
  onRetry,
  onReauthenticate,
}: {
  sync: SyncEngineSnapshot
  onRetry: () => void
  onReauthenticate?: () => void
}) {
  if (sync.phase === 'syncing') return null
  if (!sync.enrolled || !sync.browserOnline) return null
  if (!syncFaultNeedsAction(sync.lastError)) return null

  const personSession = isPersonSessionSyncError(sync.lastError)
  return (
    <Alert tone="warn" role="alert" icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}>
      <NoteLine
        action={
          !personSession ? undefined : onReauthenticate ? (
            <NoteAction onPress={onReauthenticate}>
              <Lock size={14} aria-hidden />
              {S.syncStatus.reauthenticate}
            </NoteAction>
          ) : (
            <NoteAction onPress={onRetry}>
              <RefreshCw size={14} aria-hidden />
              {S.syncStatus.retry}
            </NoteAction>
          )
        }
      >
        {userFacingSyncError(sync.lastError)}
      </NoteLine>
    </Alert>
  )
}
