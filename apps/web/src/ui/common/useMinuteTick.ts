import { useEffect, useState } from 'react'
import { nowIso } from '@/core/clock'

/**
 * A clock that advances once per minute while the component is mounted.
 *
 * Used for bedside labour duration display — second precision would flicker without helping
 * anyone, and a static render would lie after the first minute on the ward board.
 */
export function useMinuteTick(): string {
  const [at, setAt] = useState(nowIso)
  useEffect(() => {
    const id = window.setInterval(() => setAt(nowIso()), 60_000)
    return () => window.clearInterval(id)
  }, [])
  return at
}
