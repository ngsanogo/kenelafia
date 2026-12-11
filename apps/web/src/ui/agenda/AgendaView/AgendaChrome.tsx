import type { FormEvent } from 'react'
import { CalendarOff, CalendarPlus, ChevronLeft, ChevronRight, Globe } from 'lucide-react'
import { Button, IconButton, Kbd, SegmentedControl } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { PractitionerFilter } from '@/auth/practitioners'
import type { User } from '@kenelafia/domain/entities'
import { WeekStrip } from '../WeekStrip'
import { publicBookingPath } from '@/booking/publicRoute'
import type { SiteSingleton } from '@kenelafia/domain/identity'

export type CalendarView = 'week' | 'day' | 'waiting' | 'waitlist'

/** Agenda title row, view switcher, week strip, filters and booking actions. */
export function AgendaChrome({
  view,
  onViewChange,
  title,
  daySummary,
  canBook,
  receivesPatients,
  practitioners,
  practitionerFilter,
  onPractitionerFilter,
  days,
  selectedDay,
  today,
  dayCounts,
  weekRangeLabel,
  onShiftPeriod,
  onGoToToday,
  onPickDay,
  code,
  onCodeChange,
  onFindCode,
  onBook,
  onManageUnavailability,
  bookingSite,
}: {
  view: CalendarView
  onViewChange: (view: CalendarView) => void
  title: string
  daySummary: string | null
  canBook: boolean
  receivesPatients: boolean
  practitioners: User[]
  practitionerFilter: PractitionerFilter
  onPractitionerFilter: (value: PractitionerFilter) => void
  days: string[]
  selectedDay: string
  today: string
  dayCounts: Map<string, number>
  weekRangeLabel: string
  onShiftPeriod: (delta: number) => void
  onGoToToday: () => void
  onPickDay: (iso: string) => void
  code: string
  onCodeChange: (code: string) => void
  onFindCode: (event: FormEvent) => void
  onBook: () => void
  onManageUnavailability: () => void
  bookingSite: SiteSingleton | null
}) {
  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink first-letter:uppercase">{title}</h1>
          {daySummary ? <p className="mt-1 text-sm text-muted">{daySummary}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view === 'week' || view === 'day' ? (
            <div className="flex items-center gap-1">
              <IconButton label={S.agenda.prevPeriod} onPress={() => onShiftPeriod(-1)}>
                <ChevronLeft size={18} aria-hidden />
              </IconButton>
              <Button variant="quiet" onPress={onGoToToday} aria-keyshortcuts={S.agenda.keyToday}>
                {S.agenda.today} <Kbd decorative>{S.agenda.keyToday}</Kbd>
              </Button>
              <IconButton label={S.agenda.nextPeriod} onPress={() => onShiftPeriod(1)}>
                <ChevronRight size={18} aria-hidden />
              </IconButton>
            </div>
          ) : null}
          <SegmentedControl
            aria-label={S.agenda.viewMode}
            selected={view}
            onSelect={onViewChange}
            options={[
              { id: 'day', label: S.agenda.viewDay },
              { id: 'week', label: S.agenda.viewWeek },
              { id: 'waiting', label: S.waitingRoom.title },
              { id: 'waitlist', label: S.waitlist.title },
            ]}
          />
        </div>
      </header>

      {view === 'day' || view === 'week' ? (
        <div className="flex flex-col gap-4">
          {view === 'day' ? (
            <WeekStrip
              days={days}
              selectedDay={selectedDay}
              today={today}
              counts={dayCounts}
              label={S.agenda.weekOf(weekRangeLabel)}
              onPick={onPickDay}
            />
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            {practitioners.length > 1 ? (
              <label className="flex flex-col gap-1 text-sm font-medium text-ink">
                {S.agenda.practitionerFilter}
                <select
                  value={practitionerFilter}
                  onChange={(e) => onPractitionerFilter(e.target.value)}
                  className="min-h-10 rounded-t-md border-0 border-b border-edge bg-fill px-3 text-sm text-ink hover:bg-fill-strong"
                >
                  <option value="all">{S.agenda.filterAllPractitioners}</option>
                  {receivesPatients ? <option value="me">{S.agenda.filterMyAgenda}</option> : null}
                  {practitioners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="flex flex-col gap-1 text-sm font-medium text-ink">
              {S.agenda.jumpToDate}
              <input
                type="date"
                value={selectedDay}
                onChange={(e) => {
                  if (e.target.value) onPickDay(e.target.value)
                }}
                className="min-h-10 rounded-t-md border-0 border-b border-edge bg-fill px-3 text-sm text-ink tabular-nums hover:bg-fill-strong"
              />
            </label>
            {canBook ? (
              // The code the public page tells the patient to show at the desk.
              <form className="flex items-end gap-1" onSubmit={onFindCode}>
                <label className="flex flex-col gap-1 text-sm font-medium text-ink">
                  {S.booking.codeLabel}
                  <input
                    type="text"
                    value={code}
                    onChange={(e) => onCodeChange(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    title={S.booking.codeHint}
                    className="min-h-10 w-36 rounded-t-md border-0 border-b border-edge bg-fill px-3 text-sm text-ink uppercase hover:bg-fill-strong"
                  />
                </label>
                <Button type="submit" variant="quiet">
                  {S.booking.codeFind}
                </Button>
              </form>
            ) : null}
            {canBook ? (
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Button onPress={onBook} aria-keyshortcuts={S.agenda.keyNew}>
                  <CalendarPlus size={16} aria-hidden /> {S.agenda.bookNew}{' '}
                  <Kbd decorative>{S.agenda.keyNew}</Kbd>
                </Button>
                <Button variant="quiet" onPress={onManageUnavailability}>
                  <CalendarOff size={16} aria-hidden /> {S.unavailability.manage}
                </Button>
                {bookingSite ? (
                  // The patient's own page, in a new tab: what a patient sees, booked against the
                  // server like any phone.
                  <a
                    href={publicBookingPath(bookingSite.siteId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium text-ink transition-colors hover:bg-fill"
                  >
                    <Globe size={16} aria-hidden /> {S.booking.patientPage}
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
