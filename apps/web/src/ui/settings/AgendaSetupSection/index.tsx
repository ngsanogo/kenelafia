import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import { S } from '@/i18n'
import { Card } from '@/ui/common/primitives'
import { BookingPolicyPanel } from './BookingPolicyPanel'
import { HoursPanel } from './HoursPanel'
import { MotivesPanel } from './MotivesPanel'

/**
 * Settings → agenda/booking: motives and clinician hours (`agenda:configure`); online-booking
 * rules on the site (`settings:write`).
 */
export function AgendaSetupSection({
  rt,
  session,
  site,
  onSiteUpdated,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  onSiteUpdated: (site: SiteSingleton) => void
}) {
  return (
    <Card
      title={S.agendaSetup.title}
      description={S.agendaSetup.intro}
      bodyClassName="flex flex-col gap-10"
    >
      <MotivesPanel rt={rt} session={session} />
      <HoursPanel rt={rt} session={session} />
      {sessionCan(session, 'settings:write') ? (
        <BookingPolicyPanel rt={rt} session={session} site={site} onSiteUpdated={onSiteUpdated} />
      ) : null}
    </Card>
  )
}
