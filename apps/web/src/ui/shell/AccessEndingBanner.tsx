import { CalendarClock } from 'lucide-react'
import type { User } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { Alert } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { facilityToday, userAccessEnd } from '@/auth/accessEnd'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'

/**
 * Tells the person signed in that their access ends within the week, so that the end is no
 * surprise at the door and they can ask for it to be moved in time. Nothing to dismiss: the date
 * stays true until the administrator moves it.
 */
export function AccessEndingBanner({
  user,
  site,
  nowMs,
}: {
  user: Pick<User, 'accessEndsOn'>
  site: Pick<SiteSingleton, 'timeZone'>
  nowMs?: number
}) {
  if (!user.accessEndsOn) return null
  if (userAccessEnd(user, facilityToday(site, nowMs)) !== 'ending') return null
  return (
    <Alert tone="info" role="status" icon={<CalendarClock size={16} aria-hidden />}>
      {fmt(S.settings.accessEndingBanner, { date: formatRecordedDate(user.accessEndsOn) })}
    </Alert>
  )
}
