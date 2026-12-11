import { describe, expect, it } from 'vitest'
import { accountPasswordIssue } from './password.js'
import {
  CHART_ACCESS_REQUEST_REASON_MAX,
  isChartGrantDuration,
  parseChartAccessRequestReason,
  validateChartAccessRequestCreate,
  normalizeAccountLogin,
  parseDisplayName,
  validatePersonMfaCodeRequest,
  validatePersonMfaCompleteRequest,
  validatePersonMfaSetupRequest,
} from './ecosystem.js'

describe('normalizeAccountLogin', () => {
  it('folds case and accepts a short identifier', () => {
    expect(normalizeAccountLogin('  Moussa.K  ')).toBe('moussa.k')
  })

  it('refuses a blank, a one-character, or a spaced login', () => {
    expect(normalizeAccountLogin('  ')).toBeNull()
    expect(normalizeAccountLogin('ab')).toBeNull()
    expect(normalizeAccountLogin('moussa k')).toBeNull()
  })
})

describe('parseDisplayName', () => {
  it('collapses whitespace', () => {
    expect(parseDisplayName('  Awa   Traoré  ')).toBe('Awa Traoré')
  })

  it('refuses an empty name and a control character', () => {
    expect(parseDisplayName('   ')).toBeNull()
    expect(parseDisplayName('Awa\u0007Traoré')).toBeNull()
  })
})

describe('accountPasswordIssue', () => {
  it('accepts a password the account screen will also accept', () => {
    expect(accountPasswordIssue('SecurePass2024!')).toBeNull()
  })

  it('refuses a short password and the product name', () => {
    expect(accountPasswordIssue('Ab1')).toBe('too-short')
    expect(accountPasswordIssue('Kenelafia2024!')).toBe('trivial')
  })
})

describe('isChartGrantDuration', () => {
  it('accepts the four server-resolved presets', () => {
    expect(isChartGrantDuration('until_revoked')).toBe(true)
    expect(isChartGrantDuration('1d')).toBe(true)
    expect(isChartGrantDuration('7d')).toBe(true)
    expect(isChartGrantDuration('30d')).toBe(true)
  })

  it('refuses anything else', () => {
    expect(isChartGrantDuration('2d')).toBe(false)
    expect(isChartGrantDuration(7)).toBe(false)
    expect(isChartGrantDuration(undefined)).toBe(false)
  })
})

describe('account-door MFA bodies', () => {
  it('accepts a setup with no body, an empty body, or a current code', () => {
    expect(validatePersonMfaSetupRequest(undefined)).toEqual({ ok: true, value: {} })
    expect(validatePersonMfaSetupRequest({})).toEqual({ ok: true, value: {} })
    expect(validatePersonMfaSetupRequest({ currentCode: '123456' })).toEqual({
      ok: true,
      value: { currentCode: '123456' },
    })
  })

  it('refuses a setup whose current code is not a short string', () => {
    expect(validatePersonMfaSetupRequest({ currentCode: 123456 })).toEqual({
      ok: false,
      errors: [{ field: 'currentCode', code: 'validation.invalid_type' }],
    })
    expect(validatePersonMfaSetupRequest({ currentCode: '1'.repeat(17) })).toEqual({
      ok: false,
      errors: [{ field: 'currentCode', code: 'validation.max_length' }],
    })
    expect(validatePersonMfaSetupRequest([])).toEqual({
      ok: false,
      errors: [{ field: 'body', code: 'validation.invalid_type' }],
    })
  })

  it('requires a code to confirm or disable', () => {
    expect(validatePersonMfaCodeRequest({ code: '000000' })).toEqual({
      ok: true,
      value: { code: '000000' },
    })
    expect(validatePersonMfaCodeRequest({})).toEqual({
      ok: false,
      errors: [{ field: 'code', code: 'validation.required' }],
    })
    expect(validatePersonMfaCodeRequest('000000')).toEqual({
      ok: false,
      errors: [{ field: 'body', code: 'validation.invalid_type' }],
    })
  })

  it('requires a bounded ticket and a code to complete a challenged sign-in', () => {
    expect(validatePersonMfaCompleteRequest({ ticket: 't', code: '000000' })).toEqual({
      ok: true,
      value: { ticket: 't', code: '000000' },
    })
    expect(validatePersonMfaCompleteRequest({ code: '000000' })).toEqual({
      ok: false,
      errors: [{ field: 'ticket', code: 'validation.required' }],
    })
    expect(validatePersonMfaCompleteRequest({ ticket: 'x'.repeat(129), code: '000000' })).toEqual({
      ok: false,
      errors: [{ field: 'ticket', code: 'validation.max_length' }],
    })
    expect(validatePersonMfaCompleteRequest({ ticket: 't' })).toEqual({
      ok: false,
      errors: [{ field: 'code', code: 'validation.required' }],
    })
  })
})

describe('chart-access request body', () => {
  const patientId = '00000000-0000-4000-8000-000000000001'

  it('normalises a motive and treats blank as none', () => {
    expect(parseChartAccessRequestReason('  second   opinion ')).toEqual({
      ok: true,
      value: 'second opinion',
    })
    expect(parseChartAccessRequestReason('   ')).toEqual({ ok: true, value: null })
    expect(parseChartAccessRequestReason(undefined)).toEqual({ ok: true, value: null })
  })

  it('refuses a motive over the limit instead of cutting it', () => {
    expect(parseChartAccessRequestReason('x'.repeat(CHART_ACCESS_REQUEST_REASON_MAX))).toMatchObject({
      ok: true,
    })
    expect(parseChartAccessRequestReason('x'.repeat(CHART_ACCESS_REQUEST_REASON_MAX + 1))).toEqual({
      ok: false,
      code: 'validation.max_length',
    })
    expect(parseChartAccessRequestReason(42)).toEqual({ ok: false, code: 'validation.invalid_type' })
  })

  it('validates the whole body, field by field', () => {
    expect(validateChartAccessRequestCreate({ patientId, reason: ' why ' })).toEqual({
      ok: true,
      value: { patientId, reason: 'why' },
    })
    expect(validateChartAccessRequestCreate({ patientId })).toEqual({ ok: true, value: { patientId } })
    expect(validateChartAccessRequestCreate({ patientId: 'nope' })).toEqual({
      ok: false,
      errors: [{ field: 'patientId', code: 'validation.invalid_uuid_v4' }],
    })
    expect(
      validateChartAccessRequestCreate({
        patientId,
        reason: 'x'.repeat(CHART_ACCESS_REQUEST_REASON_MAX + 1),
      }),
    ).toEqual({ ok: false, errors: [{ field: 'reason', code: 'validation.max_length' }] })
  })
})
