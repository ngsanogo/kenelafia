import { Alert } from '@/ui/common/primitives'
import { NoteAction, NoteLine } from '@/ui/common/NoteAction'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { Session } from '@/auth/session'
import { BookingAttachPanel } from '../BookingAttachPanel'
import { AgendaBoard } from './AgendaBoard'
import { AgendaChrome } from './AgendaChrome'
import { AgendaModals } from './AgendaModals'
import { useAgenda } from './useAgenda'

/**
 * The agenda. The day is a register — one line per patient, the next one already
 * chosen, its act one key away; the week is a time grid, where free time shows as space.
 */
export function AgendaView({
  rt,
  session,
  onOpenPatient,
  onStartAppointment,
}: {
  rt: AppRuntime
  session: Session
  onOpenPatient: (patientId: string) => void
  onStartAppointment: (appointment: Appointment, patient: Patient, programId: ProgramId) => void
}) {
  const a = useAgenda({ rt, session, onOpenPatient, onStartAppointment })

  return (
    <div className="flex flex-col gap-6">
      {a.canBook && a.pendingError ? (
        <Alert tone="warn" role="alert">
          <NoteLine
            action={<NoteAction onPress={() => void a.reloadPending()}>{S.common.retry}</NoteAction>}
          >
            {a.pendingError}
          </NoteLine>
        </Alert>
      ) : null}
      {a.canBook ? (
        <BookingAttachPanel
          rt={rt}
          session={session}
          siteId={session.ctx.siteId}
          bookings={a.pending}
          practitionerNames={a.practitionerNames}
          onAttached={a.reloadAll}
        />
      ) : null}

      <AgendaChrome
        view={a.view}
        onViewChange={(next) => {
          // A week block opens a sheet as soon as it is chosen: do not carry the day's choice over.
          if (next === 'week') a.setSelectedId(null)
          a.setView(next)
        }}
        title={a.title}
        daySummary={
          a.view === 'day'
            ? S.agenda.daySummary(a.dayRows.length + a.dayPending.length, a.waitingCount)
            : null
        }
        canBook={a.canBook}
        receivesPatients={a.receivesPatients}
        practitioners={a.practitioners}
        practitionerFilter={a.practitionerFilter}
        onPractitionerFilter={a.setPractitionerFilter}
        days={a.days}
        selectedDay={a.selectedDay}
        today={a.today}
        dayCounts={a.dayCounts}
        weekRangeLabel={a.weekRangeLabel}
        onShiftPeriod={a.shiftPeriod}
        onGoToToday={a.goToToday}
        onPickDay={a.pickDay}
        code={a.code}
        onCodeChange={a.setCode}
        onFindCode={(e) => void a.findCode(e)}
        onBook={() => a.setBooking({ date: a.selectedDay, time: '09:00' })}
        onManageUnavailability={() => a.setManagingUnavailability(true)}
        bookingSite={a.bookingSite}
      />

      {a.loadError ? (
        <p className="text-sm text-alert" role="alert">
          {a.loadError}
        </p>
      ) : null}

      <AgendaBoard
        view={a.view}
        loading={a.loading}
        loadError={a.loadError}
        hasData={a.data !== null}
        wide={a.wide}
        canBook={a.canBook}
        canStartVisit={a.canStartVisit}
        rt={rt}
        session={session}
        practitioners={a.practitioners}
        practitionerNames={a.practitionerNames}
        patients={a.patients}
        motiveNames={a.motiveNames}
        showPractitioner={a.showPractitioner}
        days={a.days}
        today={a.today}
        filteredRows={a.filteredRows}
        shownPending={a.shownPending}
        shownUnavailability={a.shownUnavailability}
        dayRows={a.dayRows}
        dayPending={a.dayPending}
        dayUnavailability={a.dayUnavailability}
        selectedAppt={a.selectedAppt}
        detailProps={a.detailProps}
        nowOnDay={a.nowOnDay}
        pending={a.pending}
        onOpenPatient={onOpenPatient}
        onStartAppointment={onStartAppointment}
        onChanged={a.reloadAll}
        onOpenDay={(day) => {
          a.pickDay(day)
          a.setView('day')
        }}
        onSelectWeek={(appt) => a.setSelectedId(appt.id)}
        onBookDay={a.canBook ? (day) => a.setBooking({ date: day, time: '09:00' }) : undefined}
        onBookSelectedDay={() => a.setBooking({ date: a.selectedDay, time: '09:00' })}
        onAttach={a.canBook ? a.setAttaching : undefined}
        onSelectDay={(appt) => {
          a.setSelectedId(appt.id)
          a.setSheetOpen(true)
        }}
        onActivate={a.activate}
      />

      <AgendaModals
        view={a.view}
        wide={a.wide}
        sheetOpen={a.sheetOpen}
        detailProps={a.detailProps}
        onCloseSheet={() => {
          a.setSheetOpen(false)
          if (a.view === 'week') a.setSelectedId(null)
        }}
        cancelling={a.cancelling}
        onCloseCancel={() => a.setCancelling(null)}
        onConfirmCancel={(reason, wholeSeries) => {
          if (a.cancelling) void a.confirmCancel(a.cancelling, reason, wholeSeries)
        }}
        rescheduling={a.rescheduling}
        onCloseReschedule={() => a.setRescheduling(null)}
        onSubmitReschedule={(draft) => {
          if (!a.rescheduling) return Promise.resolve()
          return a.confirmReschedule(a.rescheduling, draft)
        }}
        booking={a.booking}
        onCloseBooking={() => a.setBooking(null)}
        onBooked={() => {
          a.notify({ message: S.agenda.toastBooked, tone: 'success' })
          a.reloadAll()
        }}
        managingUnavailability={a.managingUnavailability}
        onCloseUnavailability={() => a.setManagingUnavailability(false)}
        onUnavailabilityChanged={a.reloadAll}
        freedSlot={a.freedSlot}
        onCloseFreedSlot={() => a.setFreedSlot(null)}
        onFreedSlotBooked={() => {
          a.setFreedSlot(null)
          a.reloadAll()
        }}
        attaching={a.attaching}
        onCloseAttach={() => a.setAttaching(null)}
        onAttached={a.reloadAll}
        rt={rt}
        session={session}
        practitioners={a.practitioners}
        practitionerNames={a.practitionerNames}
        motives={a.motives}
        pending={a.pending}
      />
    </div>
  )
}
