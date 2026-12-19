import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { StaffBooking } from '@kenelafia/api-contract'
import type { RescheduleDraft } from '../../appointment/RescheduleAppointmentModal'
import { S } from '@/i18n'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { AppRuntime } from '@/app/runtime'
import type { Appointment, Patient, WaitlistEntry } from '@kenelafia/domain/entities'
import {
  listAppointmentsInRange,
  listPatientAppointments,
  checkInAppointment,
  cancelAppointment,
  cancelAppointmentSeries,
  markNoShowAppointment,
  rescheduleAppointment,
  rescheduleAppointmentSeries,
} from '@/repo/appointments'
import { minutesBetween, normalizeLocalDateTime } from '@kenelafia/api-contract'
import {
  filterAppointmentsByPractitioner,
  listBookablePractitioners,
  listStaff,
  type PractitionerFilter,
} from '@/auth/practitioners'
import { enabledPrograms } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import { addDays } from '@/clinical/obstetric'
import { todayLocalIso } from '@/core/clock'
import { mayCheckIn } from '@kenelafia/domain/appointmentActs'
import { sessionCan, type Session } from '@/auth/session'
import { loadSite } from '@/app/runtime'
import { formatDayLong, formatWeekRange, snapSelectedDay, weekStart } from '../agendaFormat'
import { waitlistCandidatesForSlot } from '@/repo/waitlist'
import { registerOrder, unavailabilityOnDay } from '../DayRegister'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { useMediaQuery } from '@/ui/common/useMediaQuery'
import { useNotify } from '@/ui/common/Toast'
import { userFacingError } from '@/ui/common/errorMessage'
import { useLoadable } from '@/ui/common/useLoadable'
import { usePendingBookings } from '../usePendingBookings'
import {
  confirmationCodeNote,
  findByConfirmationCode,
  normalizeConfirmationCode,
  pendingOnDay,
} from '@/booking/pendingBookings'
import { listMotives } from '@/repo/visitMotives'
import { NO_SHOWS_BEFORE_BLOCK, noShowCount, setOnlineBookingBlock } from '@/booking/bookingBlocks'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AgendaDetailProps } from './AgendaBoard'
import type { CalendarView } from './AgendaChrome'
import { useNowStamp, weekDays } from './agendaHelpers'

/** Agenda navigation, loaded week data, acts and modal state for {@link AgendaView}. */
export function useAgenda({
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
  // What this person may do here. A cashier reads the agenda (to find who to bill) but books
  // nothing and starts no consultation: the buttons are hidden rather than offered and refused.
  const canBook = sessionCan(session, 'appointment:write')
  const canStartVisit = sessionCan(session, 'clinical:write')
  const notify = useNotify()
  // Workstation LOCAL date (not UTC instant): in UTC+ zones, `nowIso().slice(0,10)` would return
  // yesterday for the first hour after midnight, anchoring the agenda on the wrong day.
  const today = todayLocalIso()
  const [anchor, setAnchor] = useState(today)
  const [selectedDay, setSelectedDay] = useState(today)
  // The day register is where a working day happens; the week grid is one press away.
  const [view, setView] = useState<CalendarView>('day')
  /**
   * The chosen appointment, by id: the detail re-reads it from the latest rows after every act and
   * every sync. A kept copy went stale — the row said "checked in at 14:03" while the detail still
   * offered to check the patient in.
   */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** On a narrow screen, a row the person picked opens in a sheet (not one the agenda pre-chose). */
  const [sheetOpen, setSheetOpen] = useState(false)
  const [cancelling, setCancelling] = useState<Appointment | null>(null)
  /** The appointment being moved, with the series starts frozen when the modal opened. */
  const [rescheduling, setRescheduling] = useState<{
    appointment: Appointment
    seriesBaselines?: Record<string, string>
  } | null>(null)
  const [booking, setBooking] = useState<{ date: string; time: string } | null>(null)
  const [managingUnavailability, setManagingUnavailability] = useState(false)
  const [freedSlot, setFreedSlot] = useState<{
    cancelled: Appointment
    candidates: WaitlistEntry[]
    patients: Map<string, Patient>
  } | null>(null)
  const [practitionerFilter, setPractitionerFilter] = useState<PractitionerFilter>('all')
  const [bookingSite, setBookingSite] = useState<SiteSingleton | null>(null)
  /** An online booking opened from its row in the day, or found by its confirmation code. */
  const [attaching, setAttaching] = useState<StaffBooking | null>(null)
  const [code, setCode] = useState('')
  // The chosen appointment shows beside the register only where the register keeps its columns:
  // from 1,200 px, with the navigation rail beside both (`AgendaBoard`'s grid says the same).
  // Below, from 1,024 px, the panel overlapped the register's last columns; it opens in a sheet.
  const wide = useMediaQuery('(min-width: 1200px)')
  const nowStamp = useNowStamp()

  const start = weekStart(anchor)
  const weekEnd = addDays(start, 6)
  // Formatted here, before `start` reaches any memoised dependency list: React Compiler treats a
  // value handed to a function AFTER a memo as possibly mutated, and would drop the memoisation.
  const weekRangeLabel = formatWeekRange(start, weekEnd)
  // Plain values: React Compiler memoises them; the effect below keys on the week's first day.
  const days = weekDays(start)

  useEffect(() => {
    setSelectedDay((prev) => snapSelectedDay(weekDays(start), prev, today))
  }, [start, today])

  // The displayed week IS the source: navigating to another week resets to a skeleton in the same
  // render, so the register never shows last week's appointments under the new header.
  //
  // The range is spelled as two dedicated strings rather than `start`/`end`, which the grid below
  // keeps passing to helpers: React Compiler cannot prove a value handed to a function stays
  // unmutated, and would otherwise drop the memoisation of this load — i.e. reset the source.
  const rangeFrom = `${weekStart(anchor)}T00:00:00`
  const rangeTo = `${addDays(weekStart(anchor), 7)}T00:00:00`
  const load = useCallback(async () => {
    const [appts, site, bookable, staff, motives, unavail] = await Promise.all([
      listAppointmentsInRange(rt.db, rt.repos, rangeFrom, rangeTo),
      loadSite(rt.db),
      listBookablePractitioners(rt),
      listStaff(rt),
      listMotives(rt.repos, { includeArchived: true }),
      // Raw rows on purpose: the shading only needs the overlap axes, which are cleartext
      // clearKeys. The sealed `note` is hydrated in the management modal only.
      rt.db.practitionerUnavailabilities.where('del').equals(0).toArray(),
    ])
    if (site) setBookingSite(site)
    const enabledIds = new Set(enabledPrograms(site?.enabledPrograms).map((p) => p.id))
    const patients = await hydratePatientsById(
      rt.repos,
      appts.map((a) => a.patientId),
    )
    return {
      rows: appts.filter((a) => a.status !== 'cancelled'),
      unavailRows: unavail,
      practitioners: bookable,
      staff,
      motives,
      motiveNames: new Map(motives.map((m) => [m.id, m.label])),
      patients,
      enabledIds,
    }
  }, [rt, rangeFrom, rangeTo])
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  const loading = data === null && loadError === null
  const rows = useMemo(() => data?.rows ?? [], [data])
  const unavailRows = useMemo(() => data?.unavailRows ?? [], [data])
  const practitioners = useMemo(() => data?.practitioners ?? [], [data])
  const staff = useMemo(() => data?.staff ?? [], [data])
  const motives = useMemo(() => data?.motives ?? [], [data])
  const motiveNames = useMemo(() => data?.motiveNames ?? new Map<string, string>(), [data])
  // Online bookings still waiting for a chart hold their time: shown in the day, counted
  // by every clash warning, warned about by an absence.
  const { pending, reload: reloadPending, loadError: pendingError } = usePendingBookings(rt, session)
  // "My agenda" only for someone patients are booked with: the desk has none.
  const receivesPatients = practitioners.some((p) => p.id === session.user.id)
  const patients = useMemo(() => data?.patients ?? new Map<string, Patient>(), [data])
  const enabledIds = useMemo(() => data?.enabledIds ?? new Set<ProgramId>(), [data])
  const selectedAppt = useMemo(
    () => (selectedId === null ? null : (rows.find((a) => a.id === selectedId) ?? null)),
    [rows, selectedId],
  )

  /** Re-read the week and the server's waiting bookings: after every act, every attach, every sync. */
  const reloadAll = useCallback(() => {
    void reload()
    void reloadPending()
  }, [reload, reloadPending])

  // A peer workstation booking/checking-in an appointment shows up within one sync cycle.
  useRefreshOnSyncApplied(reloadAll)

  /**
   * Run an act on an appointment, then say in one line what happened — never who: a notification
   * can be read over a shoulder. A failure says so instead of failing silently.
   */
  async function act(run: () => Promise<unknown>, done: string) {
    try {
      await run()
      notify({ message: done, tone: 'success' })
    } catch (err) {
      notify({ message: userFacingError(err), tone: 'error' })
    } finally {
      reloadAll()
    }
  }

  function handleCheckIn(a: Appointment) {
    return act(() => checkInAppointment(rt.db, rt.repos, a.id, session.ctx), S.agenda.toastCheckedIn)
  }

  // A cancelled slot should say why, for absenteeism analysis. Reason and optional whole-series
  // come from a modal, not `window.prompt`/`window.confirm` (unstyled, blocking, off-system).
  async function confirmCancel(a: Appointment, reason: string, wholeSeries: boolean) {
    const seriesId = a.seriesId?.trim()
    if (wholeSeries && seriesId) {
      await cancelAppointmentSeries(rt.db, rt.repos, seriesId, a.patientId, session.ctx, {
        reason: reason || undefined,
      })
    } else {
      await cancelAppointment(rt.db, rt.repos, a.id, session.ctx, reason || undefined)
      await proposeFreedSlot(a)
    }
    setCancelling(null)
    setSelectedId(null)
    notify({ message: S.agenda.toastCancelled, tone: 'success' })
    reloadAll()
  }

  /**
   * Rescheduling on cancellation: a single cancelled occurrence frees one concrete slot, so the
   * waiting entries able to take it are proposed. A whole-series cancel frees many slots at
   * once — no single proposal makes sense there, the waiting list tab covers it.
   */
  async function proposeFreedSlot(cancelled: Appointment) {
    const candidates = await waitlistCandidatesForSlot(rt.db, rt.repos, {
      practitionerId: cancelled.practitionerId,
      dayIso: cancelled.scheduledStart.slice(0, 10),
    })
    if (candidates.length === 0) return
    // Candidates are rarely on this week's grid: hydrate THEIR patients, not the agenda's map.
    const pmap = await hydratePatientsById(
      rt.repos,
      candidates.map((c) => c.patientId),
    )
    setFreedSlot({ cancelled, candidates, patients: pmap })
  }

  async function handleNoShow(a: Appointment) {
    await act(() => markNoShowAppointment(rt.db, rt.repos, a.id, session.ctx), S.agenda.toastNoShow)
    // From the second missed visit, offer to bar the patient's number from booking online.
    const patient = patients.get(a.patientId)
    if (!patient?.phone || !bookingSite) return
    const missed = await noShowCount(rt, a.patientId).catch(() => 0)
    if (missed < NO_SHOWS_BEFORE_BLOCK) return
    const phone = patient.phone
    notify({
      message: S.agenda.noShowRepeated(missed),
      tone: 'info',
      action: {
        label: S.agenda.blockOnlineBooking,
        onPress: () =>
          void setOnlineBookingBlock(bookingSite.siteId, phone, true)
            .then(() => notify({ message: S.agenda.onlineBookingBlocked, tone: 'success' }))
            .catch(() => notify({ message: S.agenda.onlineBookingBlockFailed, tone: 'error' })),
      },
    })
  }

  /**
   * Move/edit an appointment. A single occurrence takes an absolute new slot; "whole series" turns
   * the same time change into a uniform shift applied to the rest of the series (`notBefore` = this
   * occurrence). Thrown errors (a declared unavailability is a hard block) propagate to the modal,
   * which shows them inline and stays open.
   */
  async function confirmReschedule(
    target: { appointment: Appointment; seriesBaselines?: Record<string, string> },
    draft: RescheduleDraft,
  ) {
    const a = target.appointment
    const newStart = `${draft.date}T${draft.time}:00`
    const seriesId = a.seriesId?.trim()
    const shared = {
      durationMinutes: draft.durationMinutes,
      practitionerId: draft.practitionerId,
      resourceId: draft.resourceId,
      appointmentType: draft.appointmentType || undefined,
      motiveId: draft.motiveId,
    }
    if (draft.wholeSeries && seriesId) {
      await rescheduleAppointmentSeries(
        rt.db,
        rt.repos,
        seriesId,
        a.patientId,
        { ...shared, startShiftMinutes: minutesBetween(a.scheduledStart, newStart) },
        session.ctx,
        {
          notBefore: normalizeLocalDateTime(a.scheduledStart),
          // Frozen when the modal opened: a retry after a cut mid-move keeps the same targets.
          baselineStarts: target.seriesBaselines,
        },
      )
    } else {
      await rescheduleAppointment(
        rt.db,
        rt.repos,
        a.id,
        { ...shared, scheduledStart: newStart },
        session.ctx,
      )
    }
    notify({ message: S.agenda.toastMoved, tone: 'success' })
    reloadAll()
  }

  /**
   * The code a patient presents at the desk, as the public page asks them to: a booking still
   * waiting opens to be attached; one already attached is selected on its day.
   */
  async function findCode(event: FormEvent) {
    event.preventDefault()
    const wanted = normalizeConfirmationCode(code)
    if (!wanted) return
    const waiting = findByConfirmationCode(pending, wanted)
    if (waiting) {
      setAttaching(waiting)
      setCode('')
      return
    }
    // Attached bookings carry their code on the appointment (sealed `notes`): a month back, three ahead.
    const near = await listAppointmentsInRange(
      rt.db,
      rt.repos,
      `${addDays(today, -31)}T00:00:00`,
      `${addDays(today, 92)}T00:00:00`,
    )
    const attached = near.find((a) => a.notes === confirmationCodeNote(wanted))
    if (!attached) {
      notify({ message: S.booking.codeNotFound, tone: 'info' })
      return
    }
    pickDay(attached.scheduledStart.slice(0, 10))
    setView('day')
    setSelectedId(attached.id)
    setSheetOpen(true)
    setCode('')
    notify({ message: S.booking.codeAttached, tone: 'info' })
  }

  function goToToday() {
    setAnchor(today)
    setSelectedDay(today)
  }

  function pickDay(iso: string) {
    setAnchor(iso)
    setSelectedDay(iso)
  }

  // Chevrons ‹ › step by view: ±1 day in day view, ±1 week (7 days) in week view.
  function shiftPeriod(delta: number) {
    if (view === 'day') {
      const next = addDays(selectedDay, delta)
      setSelectedDay(next)
      setAnchor(next)
    } else {
      setAnchor(addDays(anchor, delta * 7))
    }
  }

  // Names come from every account: a visit keeps the name of whoever had it, even someone who no
  // longer receives patients.
  const practitionerNames = useMemo(() => new Map(staff.map((p) => [p.id, p.name])), [staff])

  const filteredRows = useMemo(
    () => filterAppointmentsByPractitioner(rows, practitionerFilter, session.user.id),
    [rows, practitionerFilter, session.user.id],
  )

  const filteredPractitionerId =
    practitionerFilter === 'me'
      ? session.user.id
      : practitionerFilter !== 'all'
        ? practitionerFilter
        : null
  // Declared unavailabilities of the practitioners shown: everyone's under "all", one person's
  // under a filter.
  const shownUnavailability = useMemo(
    () =>
      unavailRows
        .filter((w) => filteredPractitionerId == null || w.practitionerId === filteredPractitionerId)
        .map((w) => ({ id: w.id, practitionerId: w.practitionerId, start: w.start, end: w.end })),
    [unavailRows, filteredPractitionerId],
  )

  // The register of the chosen day: its appointments in time order, and the declared
  // unavailabilities of the practitioners it shows.
  const dayRows = useMemo(
    () =>
      filteredRows
        .filter((a) => a.scheduledStart.slice(0, 10) === selectedDay)
        .sort(registerOrder(patients, practitionerNames)),
    [filteredRows, selectedDay, patients, practitionerNames],
  )
  const dayUnavailability = useMemo(
    () => unavailabilityOnDay(shownUnavailability, selectedDay),
    [shownUnavailability, selectedDay],
  )
  // Online bookings of the clinicians shown, like their appointments.
  const shownPending = useMemo(
    () =>
      pending.filter(
        (b) => filteredPractitionerId == null || b.practitionerId === filteredPractitionerId,
      ),
    [pending, filteredPractitionerId],
  )
  const dayPending = useMemo(() => pendingOnDay(shownPending, selectedDay), [shownPending, selectedDay])
  const dayCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const day of [
      ...filteredRows.map((a) => a.scheduledStart.slice(0, 10)),
      ...shownPending.map((b) => b.start.slice(0, 10)),
    ]) {
      counts.set(day, (counts.get(day) ?? 0) + 1)
    }
    return counts
  }, [filteredRows, shownPending])
  const waitingCount = dayRows.filter((a) => a.status === 'checked-in').length
  const nowOnDay = selectedDay === today ? nowStamp.slice(11, 16) : null

  // The next patient is already chosen when the day opens: the first one waiting, else the first
  // one still to come. A choice the person made stays as long as it is on the day shown.
  useEffect(() => {
    if (view !== 'day' || loading) return
    if (selectedId !== null && dayRows.some((a) => a.id === selectedId)) return
    const next =
      dayRows.find((a) => a.status === 'checked-in') ??
      dayRows.find(
        (a) =>
          a.status === 'booked' && (nowOnDay === null || a.scheduledStart.slice(11, 16) >= nowOnDay),
      ) ??
      null
    setSelectedId(next?.id ?? null)
  }, [view, loading, dayRows, selectedId, nowOnDay])

  const showPractitioner = practitionerFilter === 'all' && practitioners.length > 1
  const selectedPatient = selectedAppt ? patients.get(selectedAppt.patientId) : undefined
  const selectedDisabled = selectedAppt != null && !enabledIds.has(selectedAppt.programId as ProgramId)

  function startVisit(a: Appointment) {
    const patient = patients.get(a.patientId)
    if (patient) onStartAppointment(a, patient, a.programId as ProgramId)
  }

  /** Enter on a register row: start the visit when this person may, else check the patient in. */
  function activate(a: Appointment) {
    const active = a.status === 'booked' || a.status === 'checked-in'
    if (
      canStartVisit &&
      active &&
      patients.has(a.patientId) &&
      enabledIds.has(a.programId as ProgramId)
    ) {
      startVisit(a)
    } else if (canBook && mayCheckIn(a, today)) {
      void handleCheckIn(a)
    } else {
      onOpenPatient(a.patientId)
    }
  }

  // Page keys, outside any field or dialog: one books, one comes back to today (letters in i18n).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      if (document.querySelector('[role="dialog"]')) return
      const key = event.key.toLowerCase()
      if (key === S.agenda.keyNew.toLowerCase() && canBook) {
        event.preventDefault()
        setBooking({ date: selectedDay, time: '09:00' })
      } else if (key === S.agenda.keyToday.toLowerCase()) {
        event.preventDefault()
        goToToday()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const detailProps: AgendaDetailProps | null = selectedAppt
    ? {
        rt,
        appointment: selectedAppt,
        patient: selectedPatient,
        practitionerName: selectedAppt.practitionerId
          ? practitionerNames.get(selectedAppt.practitionerId)
          : undefined,
        disabled: selectedDisabled,
        now: nowStamp,
        onOpenPatient: () => onOpenPatient(selectedAppt.patientId),
        onCheckIn: canBook ? () => void handleCheckIn(selectedAppt) : undefined,
        onStart: selectedPatient && canStartVisit ? () => startVisit(selectedAppt) : undefined,
        onCancel: canBook ? () => setCancelling(selectedAppt) : undefined,
        onNoShow: canBook ? () => void handleNoShow(selectedAppt) : undefined,
        onReschedule: canBook
          ? () => {
              void (async () => {
                const seriesId = selectedAppt.seriesId?.trim()
                let seriesBaselines: Record<string, string> | undefined
                if (seriesId) {
                  const series = (
                    await listPatientAppointments(rt.db, rt.repos, selectedAppt.patientId)
                  ).filter((row) => row.seriesId?.trim() === seriesId && row.status === 'booked')
                  seriesBaselines = Object.fromEntries(series.map((row) => [row.id, row.scheduledStart]))
                }
                setRescheduling({ appointment: selectedAppt, seriesBaselines })
              })()
            }
          : undefined,
      }
    : null

  const title =
    view === 'week'
      ? S.agenda.weekOf(weekRangeLabel)
      : view === 'day'
        ? formatDayLong(selectedDay)
        : view === 'waiting'
          ? S.waitingRoom.title
          : S.waitlist.title

  return {
    canBook,
    canStartVisit,
    notify,
    today,
    selectedDay,
    view,
    setView,
    setSelectedId,
    sheetOpen,
    setSheetOpen,
    cancelling,
    setCancelling,
    rescheduling,
    setRescheduling,
    booking,
    setBooking,
    managingUnavailability,
    setManagingUnavailability,
    freedSlot,
    setFreedSlot,
    practitionerFilter,
    setPractitionerFilter,
    bookingSite,
    attaching,
    setAttaching,
    code,
    setCode,
    wide,
    days,
    weekRangeLabel,
    data,
    loadError,
    loading,
    reloadPending,
    pendingError,
    pending,
    receivesPatients,
    patients,
    practitioners,
    motives,
    motiveNames,
    practitionerNames,
    filteredRows,
    shownUnavailability,
    dayRows,
    dayUnavailability,
    shownPending,
    dayPending,
    dayCounts,
    waitingCount,
    nowOnDay,
    showPractitioner,
    selectedAppt,
    detailProps,
    title,
    reloadAll,
    confirmCancel,
    confirmReschedule,
    findCode,
    goToToday,
    pickDay,
    shiftPeriod,
    activate,
    onOpenPatient,
    onStartAppointment,
    rt,
    session,
  }
}
