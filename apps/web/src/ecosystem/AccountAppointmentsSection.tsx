import { useCallback } from 'react'
import type { AccountAppointment } from '@kenelafia/api-contract'
import { S, fmt, getIntlLocaleTag } from '@/i18n'
import { SectionHeading } from '@/ui/common/primitives'
import { useLoadable } from '@/ui/common/useLoadable'
import type { EcosystemClient } from './ecosystemClient'

/** "mardi 13 octobre, 09:00" — a facility's wall clock, read as such. */
function when(wall: string): string {
  const [y, m, d] = wall.slice(0, 10).split('-').map(Number)
  const day = new Intl.DateTimeFormat(getIntlLocaleTag(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d, 12)))
  return `${day}, ${wall.slice(11, 16)}`
}

const STATUS: Record<AccountAppointment['status'], () => string> = {
  booked: () => S.ecosystem.appointmentBooked,
  cancelled: () => S.ecosystem.appointmentCancelled,
  attended: () => S.ecosystem.appointmentAttended,
  missed: () => S.ecosystem.appointmentMissed,
}

/**
 * Account appointments across establishments (upcoming first); online ones link to manage.
 */
export function AccountAppointmentsSection({ client }: { client: EcosystemClient }) {
  const load = useCallback(() => client.appointments(), [client])
  const { data, loadError } = useLoadable(load, { fallbackMessage: S.ecosystem.appointmentsError })
  const sites = [...new Map((data ?? []).map((a) => [a.siteId, a.siteName])).entries()]

  return (
    <section className="flex flex-col gap-4">
      <SectionHeading size="lg" title={S.ecosystem.appointmentsTitle} />
      {loadError ? <p className="text-alert">{loadError}</p> : null}
      {data && data.length === 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-fill px-4 py-5">
          <p className="font-medium text-ink">{S.ecosystem.noAppointments}</p>
          <p className="text-sm text-muted">{S.ecosystem.noAppointmentsHint}</p>
        </div>
      ) : null}
      <ul className="flex flex-col gap-3">
        {(data ?? []).map((a) => (
          <li key={`${a.siteId}:${a.start}`} className="rounded-md border border-line px-4 py-3">
            <p className="font-medium text-ink first-letter:uppercase">{when(a.start)}</p>
            {a.forName ? (
              <p className="text-sm font-medium text-ink">
                {fmt(S.ecosystem.appointmentFor, { name: a.forName })}
              </p>
            ) : null}
            <p className="text-ink">
              {[a.motiveLabel, a.clinicianName, a.siteName].filter(Boolean).join(' · ')}
            </p>
            <p className="text-sm text-muted">{STATUS[a.status]()}</p>
            {a.manageToken && a.status === 'booked' ? (
              <a
                href={`/r/${a.manageToken}`}
                className="mt-1 inline-block text-sm font-medium text-ink underline underline-offset-2"
              >
                {S.ecosystem.manageAppointment}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
      {sites.length > 0 ? (
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {sites.map(([siteId, siteName]) => (
            <a
              key={siteId}
              href={`/rdv/${encodeURIComponent(siteId)}`}
              className="text-sm font-medium text-ink underline underline-offset-2"
            >
              {fmt(S.ecosystem.bookAt, { site: siteName })}
            </a>
          ))}
        </div>
      ) : null}
      <a
        href="/annuaire"
        className="inline-flex min-h-12 items-center justify-center rounded-md bg-fill px-6 text-base font-medium text-ink no-underline transition-colors hover:bg-fill-strong"
      >
        {S.ecosystem.findFacility}
      </a>
    </section>
  )
}
