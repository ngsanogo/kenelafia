import { describe, expect, it } from 'vitest'
import { BODY_REQUIRED, codeField, isPlainObject, requiredFields } from './body.js'

describe('route body helpers', () => {
  it('accepts plain objects only', () => {
    expect(isPlainObject({ a: 1 })).toBe(true)
    expect(isPlainObject(null)).toBe(false)
    expect(isPlainObject([1])).toBe(false)
    expect(isPlainObject('x')).toBe(false)
  })

  it('lists every missing required field', () => {
    expect(requiredFields({ login: '', password: 'x', site: undefined })).toEqual([
      { field: 'login', code: 'validation.required' },
      { field: 'site', code: 'validation.required' },
    ])
  })

  it('bounds code fields and exposes BODY_REQUIRED', () => {
    expect(codeField({ code: '123456' }, 'code')).toBe('123456')
    expect(codeField({ code: 'x'.repeat(17) }, 'code')).toBeUndefined()
    expect(BODY_REQUIRED).toEqual({ field: 'body', code: 'validation.invalid_type' })
  })
})
