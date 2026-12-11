import { describe, expect, it } from 'vitest'
import { validateOpenIncident, validateUpdateIncident } from './securityIncidents.js'

describe('security incident validation', () => {
  it('accepts a complete opening and trims the summary', () => {
    expect(
      validateOpenIncident({ severity: 'low', category: 'availability', summary: '  Server down  ' }),
    ).toEqual({ ok: true, value: { severity: 'low', category: 'availability', summary: 'Server down' } })
  })

  it('names the first bad field of an opening', () => {
    expect(validateOpenIncident(null)).toMatchObject({ ok: false, field: 'body' })
    expect(validateOpenIncident({ severity: 'x', category: 'other', summary: 's' })).toMatchObject({
      field: 'severity',
    })
    expect(validateOpenIncident({ severity: 'low', category: 'x', summary: 's' })).toMatchObject({
      field: 'category',
    })
    expect(validateOpenIncident({ severity: 'low', category: 'other', summary: '' })).toMatchObject({
      field: 'summary',
    })
  })

  it('accepts only the known fields on an update, and at least one', () => {
    expect(validateUpdateIncident({ status: 'closed' })).toEqual({
      ok: true,
      value: { status: 'closed' },
    })
    expect(validateUpdateIncident({})).toMatchObject({ ok: false, field: 'body' })
    expect(validateUpdateIncident({ opened_by: 'x' })).toMatchObject({ ok: false, field: 'opened_by' })
    expect(validateUpdateIncident({ status: 'reopened' })).toMatchObject({ ok: false, field: 'status' })
  })

  it('validates each updatable field and trims a new summary', () => {
    expect(validateUpdateIncident('nope')).toMatchObject({ ok: false, field: 'body' })
    expect(validateUpdateIncident({ severity: 'critical' })).toEqual({
      ok: true,
      value: { severity: 'critical' },
    })
    expect(validateUpdateIncident({ severity: 'severe' })).toMatchObject({
      ok: false,
      field: 'severity',
    })
    expect(validateUpdateIncident({ summary: '  Contained  ' })).toEqual({
      ok: true,
      value: { summary: 'Contained' },
    })
    expect(validateUpdateIncident({ summary: '   ' })).toMatchObject({ ok: false, field: 'summary' })
    expect(validateUpdateIncident({ summary: 'x'.repeat(1001) })).toMatchObject({
      ok: false,
      field: 'summary',
    })
  })
})
