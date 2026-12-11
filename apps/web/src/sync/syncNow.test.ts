import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { KenelafiaDB } from '@/repo/db/schema'

vi.mock('./push', () => ({ pushAll: vi.fn() }))
vi.mock('./pull', () => ({ pullAll: vi.fn() }))
vi.mock('./auditPush', () => ({ pushAccessAudit: vi.fn() }))
vi.mock('./changelogMaintenance', () => ({ purgeAckedChangeLog: vi.fn() }))
vi.mock('./attachmentSync', () => ({
  syncAttachmentBlobs: vi.fn(),
  markAttachmentsPendingDownload: vi.fn(),
}))
// `ServerDivergenceError` stays the real class — the fail-closed test below throws one and the
// engine identifies it by `instanceof`.
vi.mock('./serverIdentity', async () => {
  const actual = await vi.importActual<typeof import('./serverIdentity')>('./serverIdentity')
  return { ...actual, assertServerIdentity: vi.fn() }
})

import { pushAll } from './push'
import { pullAll } from './pull'
import { pushAccessAudit } from './auditPush'
import { purgeAckedChangeLog } from './changelogMaintenance'
import { markAttachmentsPendingDownload, syncAttachmentBlobs } from './attachmentSync'
import { assertServerIdentity, ServerDivergenceError } from './serverIdentity'
import { syncNow } from './syncNow'

const db = {} as KenelafiaDB

beforeEach(() => {
  vi.mocked(pushAll).mockReset()
  vi.mocked(pullAll).mockReset()
  vi.mocked(pushAccessAudit).mockReset()
  vi.mocked(purgeAckedChangeLog).mockReset()
  vi.mocked(syncAttachmentBlobs).mockReset()
  vi.mocked(markAttachmentsPendingDownload).mockReset()
  vi.mocked(pushAccessAudit).mockResolvedValue(2)
  vi.mocked(purgeAckedChangeLog).mockResolvedValue(5)
  vi.mocked(syncAttachmentBlobs).mockResolvedValue({
    uploadsAttempted: 0,
    uploadsCompleted: 0,
    downloadsAttempted: 0,
    downloadsCompleted: 0,
    errors: 0,
  })
  vi.mocked(markAttachmentsPendingDownload).mockResolvedValue(0)
  vi.mocked(assertServerIdentity).mockReset()
  vi.mocked(assertServerIdentity).mockResolvedValue('ok')
})

describe('syncNow', () => {
  it('pushes then pulls then audit and purge', async () => {
    const calls: string[] = []
    vi.mocked(pushAll).mockImplementation(() => {
      calls.push('push')
      return Promise.resolve({ pushed: 1, acked: 1, errors: 0, review: 0, skipped: 0 })
    })
    vi.mocked(pullAll).mockImplementation(() => {
      calls.push('pull')
      return Promise.resolve({
        types: [],
        fetched: 0,
        applied: 0,
        skipped: 0,
        held: 0,
        incompatible: 0,
        usernameRenames: [],
        purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
      })
    })
    vi.mocked(pushAccessAudit).mockImplementation(() => {
      calls.push('audit')
      return Promise.resolve(1)
    })
    vi.mocked(purgeAckedChangeLog).mockImplementation(() => {
      calls.push('purge')
      return Promise.resolve(3)
    })
    vi.mocked(syncAttachmentBlobs).mockImplementation(() => {
      calls.push('blobs')
      return Promise.resolve({
        uploadsAttempted: 0,
        uploadsCompleted: 0,
        downloadsAttempted: 0,
        downloadsCompleted: 0,
        errors: 0,
      })
    })
    vi.mocked(markAttachmentsPendingDownload).mockImplementation(() => {
      calls.push('mark-download')
      return Promise.resolve(0)
    })

    const report = await syncNow(db, 'site', 'device')
    expect(calls).toEqual(['blobs', 'push', 'pull', 'mark-download', 'blobs', 'audit', 'purge'])
    expect(report.auditPushed).toBe(1)
    expect(report.auditFailed).toBe(false)
    expect(report.changelogPurged).toBe(3)
  })

  it('skips the acked-changelog purge when purgeChangelog is false (once-per-session, #346)', async () => {
    vi.mocked(pushAll).mockResolvedValue({ pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 })
    vi.mocked(pullAll).mockResolvedValue({
      types: [],
      fetched: 0,
      applied: 0,
      skipped: 0,
      held: 0,
      incompatible: 0,
      usernameRenames: [],
      purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
    })
    const report = await syncNow(db, 'site', 'device', { purgeChangelog: false })
    expect(purgeAckedChangeLog).not.toHaveBeenCalled()
    expect(report.changelogPurged).toBe(0)
  })

  it('runs the purge by default (a standalone call still tidies up)', async () => {
    vi.mocked(pushAll).mockResolvedValue({ pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 })
    vi.mocked(pullAll).mockResolvedValue({
      types: [],
      fetched: 0,
      applied: 0,
      skipped: 0,
      held: 0,
      incompatible: 0,
      usernameRenames: [],
      purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
    })
    const report = await syncNow(db, 'site', 'device')
    expect(purgeAckedChangeLog).toHaveBeenCalledTimes(1)
    expect(report.changelogPurged).toBe(5)
  })

  it('counts a parked attachment once, though blob sync runs twice in a cycle', async () => {
    vi.mocked(pushAll).mockResolvedValue({ pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 })
    vi.mocked(pullAll).mockResolvedValue({
      types: [],
      fetched: 0,
      applied: 0,
      skipped: 0,
      held: 0,
      incompatible: 0,
      usernameRenames: [],
      purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
    })
    // One row parked at `error`: each pass counts it unless told it was counted already.
    vi.mocked(syncAttachmentBlobs).mockImplementation((_db, _repos, _site, _device, opts) =>
      Promise.resolve({
        uploadsAttempted: 0,
        uploadsCompleted: 0,
        downloadsAttempted: 0,
        downloadsCompleted: 0,
        errors: opts?.countParked === false ? 0 : 1,
      }),
    )
    const report = await syncNow(db, 'site', 'device')
    expect(syncAttachmentBlobs).toHaveBeenCalledTimes(2)
    expect(report.attachments.errors).toBe(1)
  })

  it('sets auditFailed when the audit push throws, without failing the whole cycle', async () => {
    vi.mocked(pushAll).mockResolvedValue({ pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 })
    vi.mocked(pullAll).mockResolvedValue({
      types: [],
      fetched: 0,
      applied: 0,
      skipped: 0,
      held: 0,
      incompatible: 0,
      usernameRenames: [],
      purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
    })
    vi.mocked(pushAccessAudit).mockRejectedValue(new Error('audit_push_malformed'))
    const report = await syncNow(db, 'site', 'device')
    expect(report.auditFailed).toBe(true)
    expect(report.auditPushed).toBe(0)
  })
})

/**
 * Identity check must run before push/pull; mocking rejection alone would not prove ordering.
 */
describe('syncNow — server identity gate', () => {
  it('moves NOTHING in either direction when the identity check refuses', async () => {
    vi.mocked(assertServerIdentity).mockRejectedValue(new ServerDivergenceError('replaced'))

    await expect(syncNow(db, 'site-1', 'device-1')).rejects.toThrow(ServerDivergenceError)

    expect(syncAttachmentBlobs).not.toHaveBeenCalled()
    expect(pushAll).not.toHaveBeenCalled()
    expect(pullAll).not.toHaveBeenCalled()
    expect(markAttachmentsPendingDownload).not.toHaveBeenCalled()
    expect(pushAccessAudit).not.toHaveBeenCalled()
    expect(purgeAckedChangeLog).not.toHaveBeenCalled()
  })
})
