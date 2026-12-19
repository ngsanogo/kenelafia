import { AlertTriangle, Cloud, CloudOff, ImageOff, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react'
import { S, fmt } from '@/i18n'
import { formatRecordedDay, formatTime } from '../agenda/agendaFormat'
import type { StorageStatus } from '@/app/persist'
import { syncReviewQueueTotal, type SyncEngineSnapshot } from '@/sync/engine'
import { userFacingSyncError } from '../common/syncErrorMessage'

type SyncTone = 'primary' | 'warn' | 'error' | 'default'

/** The tone only repeats what the icon and the word say (status is never colour alone). */
/** Where the bar is crowded a word that only says all is well gives way to the module links. */
const WORD_FOLDS = 'hidden sm:inline lg:hidden 2xl:inline'

const TONE_TEXT: Record<SyncTone, string> = {
  primary: 'text-muted',
  default: 'text-muted',
  warn: 'text-warn',
  error: 'text-alert',
}

/**
 * Connectivity + sync status in the top bar: an icon and a short word, written in the
 * second ink while all is well and in the status tone when it is not. This is where the state of
 * sync lives: offline, a slow or partial send, documents still to transfer. Only a fault the person
 * must act on is also spelled out by a note under the bar.
 *
 * While all is well the word folds away where the bar is crowded (a phone, and beside the module
 * links below 1536 px); when it is not, it stays from the tablet up, so a laptop reads "Hors-ligne"
 * and not a bare icon. The icon, what waits to be sent and the time of the last success stay at
 * every width — a tablet in portrait is where an outage is lived through. The full sentence is the
 * status's accessible name and its tooltip.
 */
export function SyncStatusBadge({
  sync,
  storage,
}: {
  sync: SyncEngineSnapshot
  storage: StorageStatus | null
}) {
  const persisted = storage?.persisted ?? false
  const { label, tone, Icon } = resolveSyncLabel(sync)
  const shortLabel = shortSyncLabel(sync, label)
  const sentence = syncChipAriaLabel(sync, label, shortLabel)

  return (
    <div className="flex items-center gap-3 text-sm">
      <span
        role="status"
        aria-label={sentence}
        title={sentence}
        className={`inline-flex items-center gap-1 whitespace-nowrap ${TONE_TEXT[tone]}`}
      >
        {sync.phase === 'syncing' ? (
          <RefreshCw size={16} className="animate-spin" aria-hidden />
        ) : (
          <Icon size={16} aria-hidden />
        )}
        <span className={syncWordClass(tone)}>{shortLabel}</span>
        {pendingShown(sync) ? <span className="tabular-nums">({sync.pendingCount})</span> : null}
        {sync.lastSuccessAt ? (
          <span className="text-muted tabular-nums">{formatTime(sync.lastSuccessAt)}</span>
        ) : null}
      </span>
      {!persisted ? (
        <span
          role="status"
          aria-label={S.syncStatus.storageWarnTitle}
          className="inline-flex items-center gap-1 whitespace-nowrap text-warn"
        >
          <ShieldAlert size={16} aria-hidden />
          <span className={WORD_FOLDS}>{S.syncStatus.storageWarnShort}</span>
        </span>
      ) : null}
    </div>
  )
}

/** The status word folds beside the module links only while it says all is well. */
export function syncWordClass(tone: SyncTone): string {
  return tone === 'warn' || tone === 'error' ? 'hidden sm:inline' : WORD_FOLDS
}

/**
 * The count of changes still to send, beside the icon only when they are held back: offline, the
 * server out of reach, or a send that failed. Connected, they leave on their own, and a number
 * that rises and falls with each save tells the clinician nothing.
 */
export function pendingShown(sync: SyncEngineSnapshot): boolean {
  if (!sync.enrolled || sync.pendingCount === 0 || sync.phase === 'syncing') return false
  return !sync.live || sync.lastError != null
}

export function shortSyncLabel(sync: SyncEngineSnapshot, full: string): string {
  if (sync.phase === 'syncing') return S.syncStatus.syncingShort
  if (!sync.browserOnline) return S.syncStatus.offlineShort
  if (!sync.enrolled) return S.syncStatus.notEnrolledShort
  if (sync.serverReachability === 'down') return S.syncStatus.serverDownShort
  if (sync.lastError) return S.syncStatus.partialFailureShort
  if (sync.enrolled && syncReviewQueueTotal(sync) > 0) return S.syncStatus.reviewQueueShort
  if (sync.lastAttachmentErrors > 0) return S.syncStatus.attachmentsDegradedShort
  if (sync.live && sync.pendingCount === 0) return S.syncStatus.liveSyncedShort
  if (sync.live && sync.pendingCount > 0) return S.syncStatus.livePendingShort
  return full
}

export function resolveSyncLabel(sync: SyncEngineSnapshot): {
  label: string
  tone: SyncTone
  Icon: typeof Cloud
} {
  /**
   * First, above everything including `syncing`.
   *
   * A diverged workstation may hold the only copy of its clinical data. Any other label here —
   * "Up to date", "Offline", even "Syncing…" — would show green against a server that was wiped or
   * restored, a reassurance the app cannot back up.
   */
  if (sync.divergence) {
    return { label: S.syncStatus.divergence, tone: 'error', Icon: CloudOff }
  }
  if (sync.phase === 'syncing') {
    return { label: S.syncStatus.syncing, tone: 'primary', Icon: RefreshCw }
  }
  if (!sync.browserOnline) {
    return { label: S.syncStatus.offlineWorking, tone: 'warn', Icon: WifiOff }
  }
  if (!sync.enrolled) {
    return { label: S.syncStatus.notEnrolled, tone: 'warn', Icon: CloudOff }
  }
  if (sync.serverReachability === 'down') {
    return { label: S.syncStatus.serverDown, tone: 'error', Icon: CloudOff }
  }
  // A metadata failure comes first: transport may be fine while some CHANGES or the audit journal
  // did not land, so this must not read as green "live synced" — and it outranks an attachment-only
  // failure because clinical data itself may be at risk.
  if (sync.lastError) {
    return { label: S.syncStatus.partialFailure, tone: 'warn', Icon: Cloud }
  }
  if (sync.enrolled && syncReviewQueueTotal(sync) > 0) {
    return { label: S.syncStatus.reviewQueue, tone: 'warn', Icon: AlertTriangle }
  }
  // Metadata landed but attachment blobs did not (object storage / RustFS down): the clinical record
  // synced and only files (X-rays, PDFs) are pending. A distinct, less-alarming state so an operator
  // watching the badge sees the imaging outage instead of a green "synced".
  if (sync.lastAttachmentErrors > 0) {
    return { label: S.syncStatus.attachmentsDegraded, tone: 'warn', Icon: ImageOff }
  }
  if (sync.live && sync.pendingCount === 0) {
    return { label: S.syncStatus.liveSynced, tone: 'primary', Icon: Cloud }
  }
  if (sync.live && sync.pendingCount > 0) {
    // Connected, a save waits only for the next send: the ordinary course, not a warning.
    return { label: S.syncStatus.livePending, tone: 'default', Icon: Cloud }
  }
  return { label: S.syncStatus.checking, tone: 'default', Icon: Cloud }
}

/** The status's sentence: its label, then what is wrong, then the last success, one period each. */
export function syncChipAriaLabel(
  sync: SyncEngineSnapshot,
  fullLabel: string,
  shortLabel: string,
): string {
  const pending =
    sync.enrolled && sync.pendingCount > 0 && sync.phase !== 'syncing' ? ` (${sync.pendingCount})` : ''
  const parts = [
    `${fullLabel || shortLabel}${pending}`,
    userFacingSyncError(sync.lastError),
    sync.lastAttachmentErrors > 0 ? S.syncStatus.attachmentErrors(sync.lastAttachmentErrors) : null,
    lastSyncSentence(sync).replace(/^\. /, ''),
  ]
  const [first = '', ...rest] = parts.filter((part): part is string => Boolean(part))
  return rest.reduce(
    (sentence, part) => `${sentence}${/[.!?…]$/.test(sentence) ? ' ' : '. '}${part}`,
    first,
  )
}

/** `. Last successful sync on 5 Oct at 21:42`, in the interface language; empty before the first success. */
export function lastSyncSentence(sync: Pick<SyncEngineSnapshot, 'lastSuccessAt'>): string {
  if (!sync.lastSuccessAt) return ''
  return `. ${fmt(S.syncStatus.lastSyncAt, {
    // An instant: `formatRecordedDay` reads it as this workstation's calendar day, not UTC's.
    day: formatRecordedDay(sync.lastSuccessAt),
    time: formatTime(sync.lastSuccessAt),
  })}`
}
