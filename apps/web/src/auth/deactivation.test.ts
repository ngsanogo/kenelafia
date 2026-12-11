// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { forgetDeactivated, isDeactivatedHere, rememberDeactivated } from './deactivation'

const SITE_A = 'site-a'
const SITE_B = 'site-b'

describe('members remembered deactivated on this workstation (ETB-04)', () => {
  afterEach(() => localStorage.clear())

  it('remembers per facility, and forgets', () => {
    rememberDeactivated(SITE_A, 'u1')
    rememberDeactivated(SITE_A, 'u1')
    expect(isDeactivatedHere(SITE_A, 'u1')).toBe(true)
    // The same person deactivated in one facility may still work in another.
    expect(isDeactivatedHere(SITE_B, 'u1')).toBe(false)
    forgetDeactivated(SITE_A, 'u1')
    expect(isDeactivatedHere(SITE_A, 'u1')).toBe(false)
    expect(localStorage.length).toBe(0)
  })

  it('reads a damaged entry as nobody, never as a crash', () => {
    localStorage.setItem('kenelafia.deactivatedUsers.site-a', '{not json')
    expect(isDeactivatedHere(SITE_A, 'u1')).toBe(false)
    rememberDeactivated(SITE_A, 'u1')
    expect(isDeactivatedHere(SITE_A, 'u1')).toBe(true)
  })
})
