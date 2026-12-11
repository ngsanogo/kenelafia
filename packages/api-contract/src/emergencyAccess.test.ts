import { describe, expect, it } from 'vitest'
import {
  validateEmergencyAccessId,
  validateEmergencyAccessReview,
  validateEmergencyAccessStatus,
} from './emergencyAccess.js'

describe('emergency access review contract', () => {
  it('takes the two decisions and nothing else', () => {
    expect(validateEmergencyAccessReview({ decision: 'justified' })).toEqual({
      ok: true,
      value: { decision: 'justified' },
    })
    expect(validateEmergencyAccessReview({ decision: 'escalated' })).toMatchObject({ ok: true })
    expect(validateEmergencyAccessReview({ decision: 'ok' })).toMatchObject({
      ok: false,
      field: 'decision',
      code: 'validation.unknown_value',
    })
    expect(validateEmergencyAccessReview([])).toMatchObject({ ok: false, field: 'body' })
    expect(validateEmergencyAccessReview(undefined)).toMatchObject({ ok: false, field: 'body' })
  })

  it('reads a missing status as pending, and refuses an unknown one', () => {
    expect(validateEmergencyAccessStatus(undefined)).toEqual({ ok: true, value: 'pending' })
    expect(validateEmergencyAccessStatus('reviewed')).toEqual({ ok: true, value: 'reviewed' })
    expect(validateEmergencyAccessStatus('all')).toMatchObject({ ok: false, field: 'status' })
  })

  it('takes a journal row id only', () => {
    expect(validateEmergencyAccessId('00000000-0000-4000-8000-000000000001')).toMatchObject({
      ok: true,
    })
    expect(validateEmergencyAccessId('../reason')).toMatchObject({
      ok: false,
      code: 'validation.invalid_uuid_v4',
    })
  })
})
