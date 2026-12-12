import { useCallback, useState } from 'react'
import { useLoadEffect } from '../common/useLoadEffect'
import { AlertTriangle, Cloud, CloudOff, RefreshCw } from 'lucide-react'
import { Alert, Button, Card } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay, formatTime } from '../agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { clearSyncToken, loadSyncToken, syncApiBase } from '@/sync/config'
import { enrollDevice } from '@/sync/enroll'
import { fetchSyncStatus } from '@/sync/push'
import type { SyncReport } from '@/sync/syncNow'
import { clearPullCursors } from '@/sync/pullCursor'
import { syncReviewQueueTotal, type SyncEngineSnapshot } from '@/sync/engine'
import type { SyncStatusResponse } from '@kenelafia/api-contract'
import { SyncReviewPanel } from './SyncReviewPanel'
import { userFacingError } from '@/ui/common/errorMessage'
import { recordKindLabel } from '@/ui/common/recordKindLabel'

/**
 * Sync diagnostics: SyncEngine runs automatically; this panel is for troubleshooting and forced
 * re-sync.
 */
export function SyncPanel({
  rt,
  site,
  syncSnapshot,
  onRefresh,
  onSyncTrigger,
}: {
  rt: AppRuntime
  site: SiteSingleton
  syncSnapshot: SyncEngineSnapshot
  onRefresh: () => Promise<void>
  onSyncTrigger: () => Promise<SyncReport | null>
}) {
  const siteId = site.siteId
  const [token, setToken] = useState<string | null>(() => loadSyncToken(siteId))
  const [status, setStatus] = useState<SyncStatusResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [renameNotices, setRenameNotices] = useState<
    { userId: string; name: string; from: string; to: string }[]
  >([])

  const refresh = useCallback(async () => {
    await onRefresh()
    setToken(loadSyncToken(siteId))
    if (loadSyncToken(siteId)) {
      try {
        setStatus((await fetchSyncStatus({ siteId })) as SyncStatusResponse)
      } catch {
        setStatus(null)
      }
    }
  }, [onRefresh, siteId])

  // Snapshot fields re-trigger refresh: a new sync cycle or drained outbox is invisible to storage alone.
  useLoadEffect(refresh, [
    syncSnapshot.lastSuccessAt,
    syncSnapshot.pendingCount,
    syncSnapshot.reviewCount,
    syncSnapshot.siteReviewCount,
  ])

  const runSync = useCallback(async () => {
    if (busy) return
    setBusy(true)
    setMessage(null)
    try {
      const report = await onSyncTrigger()
      if (!report) {
        setMessage(S.sync.nothingToPush)
      } else {
        const { push, pull } = report
        if (push.pushed === 0 && pull.applied === 0 && push.errors === 0 && push.review === 0) {
          setMessage(
            pull.fetched > 0 ? S.sync.syncPullOnly(pull.applied, pull.skipped) : S.sync.nothingToPush,
          )
        } else {
          setMessage(S.sync.syncDone(push.acked, push.errors, push.review, pull.applied, pull.skipped))
        }
        if (pull.usernameRenames.length > 0) {
          setRenameNotices(pull.usernameRenames)
        } else {
          setRenameNotices([])
        }
      }
      await refresh()
    } catch (err) {
      setMessage(userFacingError(err, S.sync.error))
    } finally {
      setBusy(false)
    }
  }, [busy, onSyncTrigger, refresh])

  async function handleEnroll() {
    setBusy(true)
    setMessage(null)
    try {
      await enrollDevice(
        {
          siteId: site.siteId,
          siteName: site.name,
          codePrefix: site.codePrefix,
          deviceId: rt.device.deviceId,
          deviceLabel: rt.device.label,
        },
        { siteId: site.siteId },
      )
      setToken(loadSyncToken(siteId))
      setMessage(S.sync.enrolledMsg)
      await refresh()
    } catch (err) {
      setMessage(userFacingError(err, S.sync.error))
    } finally {
      setBusy(false)
    }
  }

  function handleClearToken() {
    clearSyncToken(siteId)
    void clearPullCursors(rt.db)
    setToken(null)
    setStatus(null)
    setMessage(S.sync.tokenCleared)
  }

  const online = syncSnapshot.browserOnline
  const serverUp = syncSnapshot.serverReachability === 'up'

  return (
    <Card title={S.sync.title} description={S.sync.hint}>
      <div className="flex flex-col gap-4">
        <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted">{S.sync.apiUrl}</dt>
            <dd className="mt-1 font-mono break-words text-ink">
              {syncApiBase() || window.location.origin}
            </dd>
          </div>
          <div>
            <dt className="text-muted">{S.sync.server}</dt>
            <dd className="mt-1 flex items-center gap-1 text-ink">
              {syncSnapshot.serverReachability === 'unknown' ? (
                '…'
              ) : (
                <>
                  {serverUp && online ? (
                    <Cloud size={16} aria-hidden className="shrink-0" />
                  ) : (
                    <CloudOff size={16} aria-hidden className="shrink-0 text-muted" />
                  )}
                  {serverUp ? S.sync.serverUp : S.sync.serverDown}
                </>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted">{S.sync.pending}</dt>
            <dd className="mt-1 text-ink tabular-nums">{syncSnapshot.pendingCount}</dd>
          </div>
          {syncReviewQueueTotal(syncSnapshot) > 0 ? (
            <div>
              <dt className="text-muted">{S.sync.review}</dt>
              <dd className="mt-1 text-ink tabular-nums">{syncReviewQueueTotal(syncSnapshot)}</dd>
            </div>
          ) : null}
          <div>
            <dt className="text-muted">{S.sync.enrolled}</dt>
            <dd className="mt-1 text-ink">{token ? S.sync.yes : S.sync.no}</dd>
          </div>
          {syncSnapshot.lastSuccessAt ? (
            <div className="sm:col-span-2">
              <dt className="text-muted">{S.sync.lastSync}</dt>
              <dd className="mt-1 text-ink tabular-nums">
                {formatRecordedDay(syncSnapshot.lastSuccessAt)} ·{' '}
                {formatTime(syncSnapshot.lastSuccessAt)}
              </dd>
            </div>
          ) : null}
          {syncSnapshot.lastAttachmentErrors > 0 ? (
            <div className="sm:col-span-2">
              <dt className="text-muted">{S.sync.attachments}</dt>
              <dd className="mt-1 flex items-center gap-1 text-alert">
                <AlertTriangle size={16} aria-hidden className="shrink-0" />
                {S.syncStatus.attachmentErrors(syncSnapshot.lastAttachmentErrors)}
              </dd>
            </div>
          ) : null}
          {status ? (
            <div className="sm:col-span-2">
              <dt className="text-muted">{S.sync.serverCounts}</dt>
              <dd className="mt-1 break-words text-ink tabular-nums">
                {Object.entries(status.entityCounts)
                  .map(([kind, n]) =>
                    fmt(S.sync.serverCount, { kind: recordKindLabel(kind), n: String(n) }),
                  )
                  .join(' · ') || '—'}
              </dd>
            </div>
          ) : null}
        </dl>

        <div className="flex flex-wrap items-center gap-2">
          {!token ? (
            // Enroll-secret is dev-only; production links via sign-in — do not offer a button that always fails.
            import.meta.env.DEV ? (
              <Button onPress={() => void handleEnroll()} isDisabled={busy || !online || !serverUp}>
                {S.sync.enroll}
              </Button>
            ) : (
              <p className="text-sm text-muted">{S.sync.enrollViaLogin}</p>
            )
          ) : (
            <Button onPress={() => void runSync()} isDisabled={busy || !online || !serverUp}>
              {busy ? S.common.loading : S.sync.pushNow}
            </Button>
          )}
          <Button variant="quiet" onPress={() => void refresh()} isDisabled={busy}>
            <RefreshCw size={16} aria-hidden />
            {S.sync.refresh}
          </Button>
          {token ? (
            <Button variant="quiet" onPress={handleClearToken} isDisabled={busy}>
              {S.sync.resetToken}
            </Button>
          ) : null}
        </div>

        {message ? (
          <p role="status" className="text-sm text-ink">
            {message}
          </p>
        ) : null}
        {renameNotices.length > 0 ? (
          <Alert tone="warn" role="status" icon={<AlertTriangle size={16} aria-hidden />}>
            <p className="font-medium">{S.sync.usernameRenamesHeader(renameNotices.length)}</p>
            <ul className="mt-1 list-inside list-disc">
              {renameNotices.map((r) => (
                <li key={r.userId}>{S.sync.usernameRenamed(r.name, r.from, r.to)}</li>
              ))}
            </ul>
          </Alert>
        ) : null}
        {/* Always mounted: an empty queue must still show « Aucun conflit » so operators can
            verify the surface before a conflict arrives. Hiding it when count === 0 made the
            review door invisible on healthy workstations (audit S1.5). */}
        <SyncReviewPanel siteId={siteId} db={rt.db} onDismissed={() => void refresh()} />
      </div>
    </Card>
  )
}
