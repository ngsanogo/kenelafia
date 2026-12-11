import { AlertTriangle, Lock, RefreshCw } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { isPersonSessionSyncError, userFacingSyncError } from '../common/syncErrorMessage'
import { NoteAction, NoteLine } from '../common/NoteAction'

/**
 * Persistent note when sync fails, with the action that fixes it — the bar's status alone is too
 * quiet for a failure.
 *
 * A lapsed person session is not a failure a retry can fix, so when the caller can lock
 * the screen the banner offers that instead: the unlock prompt re-proves the password, which mints a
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

  const message = userFacingSyncError(sync.lastError)
  const attachmentErrors = sync.lastAttachmentErrors > 0
  if (!message && !attachmentErrors) return null

  return (
    <Alert tone="warn" role="alert" icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}>
      <NoteLine
        action={
          onReauthenticate && isPersonSessionSyncError(sync.lastError) ? (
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
        {message}
        {attachmentErrors
          ? `${message ? ' ' : ''}${S.syncStatus.attachmentErrors(sync.lastAttachmentErrors)}`
          : null}
      </NoteLine>
    </Alert>
  )
}
