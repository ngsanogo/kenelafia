import { useEffect, useRef } from 'react'
import type { AcceptedBooking, PublicBookingCatalog } from '@kenelafia/api-contract'
import { calendarEvent, clockTime, longDay } from './format'
import { directionsHref, managePath, telHref } from './route'
import { P, fmt } from './strings'
import { SecondaryButton } from './ui'

type Place = Pick<PublicBookingCatalog, 'siteName' | 'address' | 'city'>

export function placeOf(place: Place): string {
  return [place.siteName, place.address, place.city].filter(Boolean).join(', ')
}

export function downloadEvent(
  site: Place & { siteId: string; timeZone?: string },
  booking: Pick<
    AcceptedBooking,
    'confirmationCode' | 'start' | 'end' | 'clinicianName' | 'motiveLabel' | 'manageToken'
  >,
): void {
  const manage = `${window.location.origin}${managePath(booking.manageToken)}`
  const text = calendarEvent({
    uid: `${booking.confirmationCode}@${site.siteId}`,
    start: booking.start,
    end: booking.end,
    ...(site.timeZone ? { timeZone: site.timeZone } : {}),
    summary: fmt(P.calendarSummary, { motive: booking.motiveLabel, site: site.siteName }),
    location: placeOf(site),
    description: [
      fmt(P.calendarDescription, { name: booking.clinicianName, code: booking.confirmationCode }),
      fmt(P.calendarManage, { link: manage }),
    ].join('\n'),
    url: manage,
    alarm: fmt(P.calendarAlarm, { site: site.siteName }),
  })
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'rendez-vous.ics'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function CodeCard({ code }: { code: string }) {
  return (
    <div className="rounded-md bg-fill px-4 py-3">
      <p className="text-sm text-muted">{P.code}</p>
      <p className="font-mono text-2xl font-semibold tracking-widest text-ink">{code}</p>
      <p className="text-sm text-muted">{P.codeHint}</p>
    </div>
  )
}

export function ReachFacility({
  place,
}: {
  place: { phone?: string; address?: string; city?: string; latitude?: number; longitude?: number }
}) {
  const directions = directionsHref(place)
  if (!place.phone && !directions) return null
  return (
    <p className="flex flex-wrap gap-x-5 gap-y-2">
      {place.phone ? (
        <a href={telHref(place.phone)} className="font-medium text-ink underline underline-offset-2">
          {fmt(P.profile.call, { phone: place.phone })}
        </a>
      ) : null}
      {directions ? (
        <a
          href={directions}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-ink underline underline-offset-2"
        >
          {P.directions}
        </a>
      ) : null}
    </p>
  )
}

export function Confirmation({
  catalog,
  booking,
}: {
  catalog: PublicBookingCatalog
  booking: AcceptedBooking
}) {
  const manage = managePath(booking.manageToken)
  const heading = useRef<HTMLHeadingElement>(null)

  // The answer takes the place of the button that asked for it: bring it into view, and say it.
  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold text-ink outline-none">
          {P.doneTitle}
        </h2>
        <p className="text-lg text-ink first-letter:uppercase">
          {fmt(P.doneWhen, {
            date: longDay(booking.start.slice(0, 10)),
            time: clockTime(booking.start),
          })}
        </p>
        <p className="text-ink">
          {booking.motiveLabel} · {fmt(P.doneWith, { name: booking.clinicianName })}
        </p>
        <p className="text-muted">{placeOf(catalog)}</p>
      </div>

      <CodeCard code={booking.confirmationCode} />

      {booking.instructions ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-ink">{P.instructionsTitle}</p>
          <p className="whitespace-pre-line text-ink">{booking.instructions}</p>
        </div>
      ) : null}

      <SecondaryButton onClick={() => downloadEvent(catalog, booking)}>
        {P.addToCalendar}
      </SecondaryButton>

      <div className="flex flex-col gap-1">
        <a
          href={manage}
          className="inline-flex min-h-12 items-center justify-center rounded-md border border-edge px-5 text-base font-medium text-ink hover:bg-fill"
        >
          {P.manage.open}
        </a>
        <p className="text-sm text-muted">{P.manage.linkHint}</p>
      </div>

      <a href="/" className="text-sm font-medium text-ink underline underline-offset-2">
        {P.backToHome}
      </a>
    </div>
  )
}
