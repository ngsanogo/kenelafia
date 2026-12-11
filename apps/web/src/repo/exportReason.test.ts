import { describe, expect, it } from 'vitest'
import {
  EXPORT_REASON_MAX_LEN,
  ExportReasonRequiredError,
  ExportReasonTooLongError,
  requireExportReason,
} from './exportReason'

describe('requireExportReason', () => {
  it('accepts a trimmed non-empty justification', () => {
    expect(requireExportReason('  transfer to referral hospital  ')).toBe(
      'transfer to referral hospital',
    )
  })

  it('refuses an empty or whitespace-only reason', () => {
    expect(() => requireExportReason('')).toThrow(ExportReasonRequiredError)
    expect(() => requireExportReason('   ')).toThrow(ExportReasonRequiredError)
  })

  it('refuses a reason longer than the cap', () => {
    expect(() => requireExportReason('x'.repeat(EXPORT_REASON_MAX_LEN + 1))).toThrow(
      ExportReasonTooLongError,
    )
  })
})
