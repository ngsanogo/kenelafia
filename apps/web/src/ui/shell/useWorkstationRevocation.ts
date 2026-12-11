import { useEffect, useRef } from 'react'
import { DEVICE_REVOKED_CODE } from '@/app/revocation'

/**
 * Hands a revoked workstation to its owner once: the server said the facility revoked it, so what
 * it holds must be erased. Once, because the erasure closes this very screen and a second call
 * would race the first.
 */
export function useWorkstationRevocation(
  lastError: string | null | undefined,
  onRevoked: (() => void) | undefined,
): void {
  const handled = useRef(false)
  useEffect(() => {
    if (lastError !== DEVICE_REVOKED_CODE || !onRevoked || handled.current) return
    handled.current = true
    onRevoked()
  }, [lastError, onRevoked])
}
