import { describe, expect, it } from 'vitest'
import { syncCycleOutcome } from './syncCycleOutcome'
import type { SyncReport } from './syncNow'

function report(
  over: Partial<SyncReport> = {},
): Pick<SyncReport, 'push' | 'attachments' | 'auditFailed'> {
  return {
    push: { pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 },
    attachments: {
      uploadsAttempted: 0,
      uploadsCompleted: 0,
      downloadsAttempted: 0,
      downloadsCompleted: 0,
      errors: 0,
    },
    auditFailed: false,
    ...over,
  }
}

describe('syncCycleOutcome', () => {
  it('is full_success when push, attachments and audit are clean', () => {
    expect(syncCycleOutcome(report())).toBe('full_success')
  })

  it('is partial_failure when push.errors > 0', () => {
    expect(
      syncCycleOutcome(report({ push: { pushed: 1, acked: 0, errors: 2, review: 0, skipped: 0 } })),
    ).toBe('partial_failure')
  })

  it('is partial_failure when attachment errors > 0', () => {
    expect(
      syncCycleOutcome(
        report({
          attachments: {
            uploadsAttempted: 1,
            uploadsCompleted: 0,
            downloadsAttempted: 0,
            downloadsCompleted: 0,
            errors: 1,
          },
        }),
      ),
    ).toBe('partial_failure')
  })

  it('is partial_failure when auditFailed', () => {
    expect(syncCycleOutcome(report({ auditFailed: true }))).toBe('partial_failure')
  })
})
