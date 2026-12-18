// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeAccount, isAccountRoute, leaveAccount } from './accountRoute'

describe('isAccountRoute', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('recognises the account door and ignores the booking door', () => {
    window.history.replaceState(null, '', '/pro/compte')
    expect(isAccountRoute()).toBe(true)
    window.history.replaceState(null, '', '/pro/compte/')
    expect(isAccountRoute()).toBe(true)
    window.history.replaceState(null, '', '/patient')
    expect(isAccountRoute()).toBe(true)
    window.history.replaceState(null, '', '/rdv/site-1')
    expect(isAccountRoute()).toBe(false)
    window.history.replaceState(null, '', '/pro/')
    expect(isAccountRoute()).toBe(false)
  })
})

describe('leaving the account door', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('returns to the clinical shell when entering a facility', () => {
    window.history.replaceState(null, '', '/pro/compte')
    closeAccount()
    expect(window.location.pathname).toBe('/pro/')
  })

  it('enters a facility from /patient on the same page', () => {
    window.history.replaceState(null, '', '/patient')
    closeAccount()
    expect(window.location.pathname).toBe('/pro/')
    expect(isAccountRoute()).toBe(false)
  })

  it('returns to the public home when the person closes the door', () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign, pathname: '/pro/compte' })
    leaveAccount()
    expect(assign).toHaveBeenCalledWith('/')
  })
})
