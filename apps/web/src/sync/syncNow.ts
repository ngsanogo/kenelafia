import { reportEvent } from '@/core/observability'
import type { KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import type { KeyProvider } from '@/repo/keyProvider'
import type { ReadGuard } from '@/auth/readGuard'
import { pushAll, type PushReport } from './push'
import { pullAll, type PullReport } from './pull'
import type { SyncClientOptions } from './config'
import { pushAccessAudit } from './auditPush'
import { pushTelemetrySafely } from './telemetryPush'
import { purgeAckedChangeLog } from './changelogMaintenance'
import { assertServerIdentity } from './serverIdentity'
import {
  markAttachmentsPendingDownload,
  syncAttachmentBlobs,
  type AttachmentSyncReport,
} from './attachmentSync'

/**
 * Full sync cycle: push outbox → pull server entities → push audit → push telemetry → purge.
 * Fixed order: local writes leave before absorbing remote state (anti-loss invariant).
 */

export interface SyncReport {
  push: PushReport
  pull: PullReport
  auditPushed: number
  /**
   * True when the access-audit push threw after clinical sync. Clinical data may already be on the
   * server; the journal hole is still a partial failure the engine must surface (not a green badge).
   */
  auditFailed: boolean
  telemetryPushed: number
  changelogPurged: number
  attachments: AttachmentSyncReport
}

export async function syncNow(
  db: KenelafiaDB,
  siteId: string,
  deviceId: string,
  opts: SyncClientOptions & {
    maxPushBatches?: number
    keyProvider?: KeyProvider
    readGuard?: ReadGuard
    /**
     * Default true so standalone sync tidies acked rows; engine passes false after the first cycle
     * (retention purge is once-per-session — re-scanning every poll is pure cost on weak hardware).
     */
    purgeChangelog?: boolean
  } = {},
): Promise<SyncReport> {
  /** Identity before any push, pull, or attachment I/O — fail closed on divergence. */
  await assertServerIdentity(db, opts)

  const keyProvider = opts.keyProvider ?? new SessionKeyProvider()
  const repos = makeRepositories(db, keyProvider)

  const attachmentsPre = await syncAttachmentBlobs(db, repos, siteId, deviceId, {
    ...opts,
    keyProvider,
  })
  const push = await pushAll(db, siteId, deviceId, opts)
  const pull = await pullAll(db, { ...opts, keyProvider })
  await markAttachmentsPendingDownload(db, opts.readGuard)
  const attachmentsPost = await syncAttachmentBlobs(db, repos, siteId, deviceId, {
    ...opts,
    keyProvider,
  })
  const attachments: AttachmentSyncReport = {
    uploadsAttempted: attachmentsPre.uploadsAttempted + attachmentsPost.uploadsAttempted,
    uploadsCompleted: attachmentsPre.uploadsCompleted + attachmentsPost.uploadsCompleted,
    downloadsAttempted: attachmentsPre.downloadsAttempted + attachmentsPost.downloadsAttempted,
    downloadsCompleted: attachmentsPre.downloadsCompleted + attachmentsPost.downloadsCompleted,
    // A document both passes failed to move is one document, not two.
    errors: new Set([...attachmentsPre.failed, ...attachmentsPost.failed]).size,
  }

  let auditPushed = 0
  let auditFailed = false
  try {
    auditPushed = await pushAccessAudit(db, opts)
  } catch (err) {
    // Best-effort for clinical continuity: do not throw after push/pull already landed. Surface the
    // journal hole via `auditFailed` so the engine treats the cycle as a partial failure.
    auditFailed = true
    reportEvent('audit.push_failed', {
      errorName: err instanceof Error ? err.name : 'Other',
    })
  }
  // Telemetry last; failures become a counter (`pushTelemetrySafely`), not a silent catch.
  const telemetryPushed = await pushTelemetrySafely(db, opts)
  const changelogPurged = opts.purgeChangelog === false ? 0 : await purgeAckedChangeLog(db)
  return { push, pull, auditPushed, auditFailed, telemetryPushed, changelogPurged, attachments }
}
