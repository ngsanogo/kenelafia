// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { isDeactivatedHere } from '@/auth/deactivation'
import { useDeactivationSignOut } from './useDeactivationSignOut'

describe('useDeactivationSignOut (ETB-04)', () => {
  afterEach(() => localStorage.clear())

  it('closes the session and remembers the person when the server says they were deactivated', () => {
    const signOut = vi.fn()
    renderHook(() => useDeactivationSignOut('auth.user_deactivated', 'site-a', 'u1', signOut))
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(isDeactivatedHere('site-a', 'u1')).toBe(true)
  })

  it('closes the session the same way when the server says the last day has passed', () => {
    const signOut = vi.fn()
    renderHook(() => useDeactivationSignOut('auth.user_access_ended', 'site-a', 'u2', signOut))
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(isDeactivatedHere('site-a', 'u2')).toBe(true)
  })

  it('does nothing on any other sync failure', () => {
    const signOut = vi.fn()
    renderHook(() => useDeactivationSignOut('auth.person_session_invalid', 'site-a', 'u1', signOut))
    renderHook(() => useDeactivationSignOut(null, 'site-a', 'u1', signOut))
    expect(signOut).not.toHaveBeenCalled()
    expect(isDeactivatedHere('site-a', 'u1')).toBe(false)
  })
})
