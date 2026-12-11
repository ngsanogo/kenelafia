// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useWorkstationRevocation } from './useWorkstationRevocation'

describe('useWorkstationRevocation (SEC-04)', () => {
  it('hands the revoked workstation over once, however often the screen renders', () => {
    const onRevoked = vi.fn()
    const { rerender } = renderHook(() => useWorkstationRevocation('auth.device_revoked', onRevoked))
    rerender()
    rerender()
    expect(onRevoked).toHaveBeenCalledTimes(1)
  })

  it('does nothing on any other sync failure', () => {
    const onRevoked = vi.fn()
    renderHook(() => useWorkstationRevocation('auth.invalid_token', onRevoked))
    renderHook(() => useWorkstationRevocation(null, onRevoked))
    expect(onRevoked).not.toHaveBeenCalled()
  })
})
