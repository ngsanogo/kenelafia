import { Clock } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { isClockSkewAlarming } from '@/sync/clockSkew'

/**
 * Says that this workstation's clock is wrong. Visits are dated with it, so the note names the gap
 * and what to fix, and stays until the next sync measures a sane clock — there is nothing to
 * dismiss: a wrong clock keeps misdating every entry. The fix is away from the screen, but it is
 * owed now: the warn tone.
 */
export function ClockSkewBanner({ sync }: { sync: SyncEngineSnapshot }) {
  const skew = sync.clockSkewMs
  if (!isClockSkewAlarming(skew)) return null
  const minutes = Math.round(Math.abs(skew) / 60_000)
  return (
    <Alert tone="warn" role="status" icon={<Clock size={16} className="text-warn" aria-hidden />}>
      {fmt(skew > 0 ? S.syncStatus.clockAhead : S.syncStatus.clockBehind, { n: minutes })}
    </Alert>
  )
}
