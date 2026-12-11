import { describe, expect, it } from 'vitest'
import { parseAuditPushResponseBody } from './auditPush'
import { SyncHttpError } from './config'

/**
 * Fail-closed parse is the cursor gate: `pushAccessAudit` only calls `writeCursor` after this
 * returns, so a malformed 200 cannot advance past events that may never have landed.
 */
describe('parseAuditPushResponseBody', () => {
  it('accepts a complete numeric verdict', () => {
    expect(parseAuditPushResponseBody({ accepted: 2, rejected: 0, failed: 0, unattested: 1 })).toEqual({
      accepted: 2,
      rejected: 0,
      failed: 0,
      unattested: 1,
    })
  })

  it('defaults missing unattested to 0 when the required counters are present', () => {
    expect(parseAuditPushResponseBody({ accepted: 1, rejected: 0, failed: 0 })).toEqual({
      accepted: 1,
      rejected: 0,
      failed: 0,
      unattested: 0,
    })
  })

  it('refuses a malformed body that must not advance the audit cursor', () => {
    expect(() => parseAuditPushResponseBody({})).toThrow(SyncHttpError)
    expect(() => parseAuditPushResponseBody({ accepted: 1 })).toThrow(/audit_push_malformed/)
    expect(() => parseAuditPushResponseBody({ accepted: '1', rejected: 0, failed: 0 })).toThrow(
      SyncHttpError,
    )
    expect(() => parseAuditPushResponseBody(null)).toThrow(SyncHttpError)
  })
})
