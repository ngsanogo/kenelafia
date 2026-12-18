import { describe, expect, it } from 'vitest'
import { parseLocationFields } from './SiteContactPanel'

describe('parseLocationFields', () => {
  it('reads a comma and a dot as the same decimal mark', () => {
    expect(parseLocationFields('12,639', '-8.003', undefined, undefined)).toEqual({
      ok: true,
      patch: { latitude: 12.639, longitude: -8.003 },
    })
    expect(parseLocationFields('12.639', '-8,003', undefined, undefined)).toEqual({
      ok: true,
      patch: { latitude: 12.639, longitude: -8.003 },
    })
  })

  it('clears both, refuses one alone, and refuses a point off the earth', () => {
    expect(parseLocationFields('', '', 12.6, -8)).toEqual({
      ok: true,
      patch: { latitude: null, longitude: null },
    })
    expect(parseLocationFields('', '', undefined, undefined)).toEqual({ ok: true, patch: {} })
    expect(parseLocationFields('12,6', '', undefined, undefined)).toEqual({ ok: false })
    expect(parseLocationFields('95', '0', undefined, undefined)).toEqual({ ok: false })
    expect(parseLocationFields('12,6', 'nope', undefined, undefined)).toEqual({ ok: false })
  })

  it('sends nothing when the point did not change', () => {
    expect(parseLocationFields('12,5', '-8', 12.5, -8)).toEqual({ ok: true, patch: {} })
  })
})
