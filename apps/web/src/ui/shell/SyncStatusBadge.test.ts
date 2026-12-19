import { describe, expect, it } from 'vitest'
import {
  lastSyncSentence,
  pendingShown,
  shortSyncLabel,
  resolveSyncLabel,
  syncChipAriaLabel,
  syncWordClass,
} from './SyncStatusBadge'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'

function snap(over: Partial<SyncEngineSnapshot> = {}): SyncEngineSnapshot {
  return {
    browserOnline: true,
    serverReachability: 'up',
    live: true,
    enrolled: true,
    pendingCount: 0,
    reviewCount: 0,
    siteReviewCount: 0,
    phase: 'idle',
    lastSuccessAt: null,
    lastError: null,
    lastAttachmentErrors: 0,
    divergence: null,
    ...over,
  }
}

describe('SyncStatusBadge helpers', () => {
  it('shortSyncLabel returns compact labels for known states', () => {
    expect(shortSyncLabel(snap(), 'full')).toMatch(/À jour|Up to date/)
    expect(shortSyncLabel(snap({ pendingCount: 2 }), 'full')).toMatch(/À envoyer|To send/i)
    expect(shortSyncLabel(snap({ browserOnline: false }), 'full')).toMatch(/Hors ligne|Offline/i)
  })

  it('counts the changes to send only while they are held back', () => {
    expect(pendingShown(snap({ pendingCount: 1816 }))).toBe(false)
    expect(resolveSyncLabel(snap({ pendingCount: 3 })).tone).toBe('default')
    expect(pendingShown(snap({ pendingCount: 12, live: false, browserOnline: false }))).toBe(true)
    expect(pendingShown(snap({ pendingCount: 12, live: false, serverReachability: 'down' }))).toBe(true)
    expect(pendingShown(snap({ pendingCount: 12, lastError: 'push failed' }))).toBe(true)
    expect(pendingShown(snap({ pendingCount: 12, live: false, phase: 'syncing' }))).toBe(false)
  })

  it('resolveSyncLabel maps server down to error tone', () => {
    const { tone } = resolveSyncLabel(snap({ serverReachability: 'down' }))
    expect(tone).toBe('error')
  })

  it('resolveSyncLabel does not show primary/green when lastError is set', () => {
    const { tone, label } = resolveSyncLabel(
      snap({ lastError: 'sync_partial', live: true, pendingCount: 0 }),
    )
    expect(tone).toBe('warn')
    expect(tone).not.toBe('primary')
    expect(label).toMatch(/incompl|Incomplete/i)
  })

  it('prefers the review queue label over a green synced state when the server holds dead letters', () => {
    expect(shortSyncLabel(snap({ live: true, siteReviewCount: 2 }), 'full')).toBe(
      S.syncStatus.reviewQueueShort,
    )
    expect(resolveSyncLabel(snap({ live: true, siteReviewCount: 1 })).label).toBe(
      S.syncStatus.reviewQueue,
    )
  })

  it('shows a DISTINCT "records synced, files pending" state when only attachments failed (#299)', () => {
    const { tone, label } = resolveSyncLabel(
      snap({ lastAttachmentErrors: 2, live: true, pendingCount: 0 }),
    )
    expect(tone).toBe('warn')
    expect(tone).not.toBe('primary')
    // The clinical record DID sync; the state must say so, not the generic "incomplete sync" that
    // implies clinical data is at risk.
    expect(label).toBe(S.syncStatus.attachmentsDegraded)
    expect(label).not.toBe(S.syncStatus.partialFailure)
    expect(shortSyncLabel(snap({ lastAttachmentErrors: 2 }), 'full')).toBe(
      S.syncStatus.attachmentsDegradedShort,
    )
  })

  it('a metadata failure OUTRANKS attachment errors — clinical risk is shown first', () => {
    const { label } = resolveSyncLabel(snap({ lastError: 'sync_partial', lastAttachmentErrors: 3 }))
    expect(label).toBe(S.syncStatus.partialFailure)
    expect(shortSyncLabel(snap({ lastError: 'x', lastAttachmentErrors: 3 }), 'full')).toBe(
      S.syncStatus.partialFailureShort,
    )
  })

  it('reads as sentences: one period between them, never two', () => {
    const sync = snap({
      lastError: 'sync_partial',
      lastAttachmentErrors: 3,
      lastSuccessAt: new Date(2026, 9, 5, 21, 42).toISOString(),
    })
    const { label } = resolveSyncLabel(sync)
    const sentence = syncChipAriaLabel(sync, label, shortSyncLabel(sync, label))
    expect(sentence).toContain(S.syncStatus.partialFailureDetail)
    expect(sentence).toContain(S.syncStatus.attachmentErrors(3))
    expect(sentence).not.toContain('..')
    expect(sentence).toMatch(/5 oct.* à 21:42/)
  })

  it('keeps the word on a laptop when something is wrong, and folds it only while all is well', () => {
    const offline = resolveSyncLabel(snap({ browserOnline: false }))
    expect(syncWordClass(offline.tone)).not.toContain('lg:hidden')
    const documents = resolveSyncLabel(snap({ lastAttachmentErrors: 6 }))
    expect(syncWordClass(documents.tone)).not.toContain('lg:hidden')
    const synced = resolveSyncLabel(snap())
    expect(syncWordClass(synced.tone)).toContain('lg:hidden')
  })

  it('names the last successful sync by day and 24-hour time, and nothing before the first (OFF-04)', () => {
    const at = new Date(2026, 9, 5, 21, 42).toISOString()
    expect(lastSyncSentence(snap({ lastSuccessAt: at }))).toMatch(/5 oct.* à 21:42/)
    expect(lastSyncSentence(snap({ lastSuccessAt: null }))).toBe('')
  })
})
