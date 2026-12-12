import { useCallback, useState } from 'react'
import { ClipboardList } from 'lucide-react'
import {
  Button,
  Card,
  EmptyState,
  DateField,
  Field,
  ModalShell,
  NativeSelect,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { PatientPicker } from '@/ui/patient/PatientPicker'
import { usePatientQuickSearch } from '@/ui/patient/usePatientQuickSearch'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient, User, WaitlistEntry } from '@kenelafia/domain/entities'
import type { StaffBooking } from '@kenelafia/api-contract'
import {
  addToWaitlist,
  listWaitingEntries,
  markWaitlistBooked,
  removeFromWaitlist,
} from '@/repo/waitlist'
import { createAppointment, createRecurringAppointments } from '@/repo/appointments'
import { deterministicUuid } from '@/core/ids'
import { loadSite } from '@/app/runtime'
import { enabledPrograms, getProgram } from '@/clinical/catalog'
import type { ProgramDef, ProgramId } from '@kenelafia/domain/programs'
import { recordedCalendarDay, todayLocalIso } from '@/core/clock'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { formatPatientName, patientContactLine } from '@/ui/patient/patientLabels'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { BookAppointmentModal, type BookAppointmentDraft } from '../appointment/BookAppointmentModal'
import { useBookingMotives } from '../appointment/useBookingMotives'
import { motiveProgramId } from '@/repo/visitMotives'
import { slotConflictViews } from '../appointment/slotConflicts'
import { formatDayLong } from './agendaFormat'
import { defaultPractitionerId } from '@/auth/practitioners'
import { userFacingError } from '@/ui/common/errorMessage'

/**
 * The waiting list: who waits for a slot, FIFO. Booking an entry opens the shared
 * booking form; on success the entry flips to `booked` with the appointment as its trace — the
 * repo does both, this panel only orchestrates. Removal (patient no longer wants it) is a soft
 * delete, asked first.
 */
export function WaitlistPanel({
  rt,
  session,
  practitioners,
  pending,
  onChanged,
}: {
  rt: AppRuntime
  session: Session
  practitioners: readonly User[]
  /** Online bookings still waiting for a chart: they hold their time. */
  pending?: readonly StaffBooking[]
  /** Called after a booking made from the list, so the agenda grid refreshes. */
  onChanged: () => void
}) {
  const [adding, setAdding] = useState(false)
  const [bookingEntry, setBookingEntry] = useState<WaitlistEntry | null>(null)
  const { motives, findNextFree } = useBookingMotives(rt)
  const confirm = useConfirm()
  const [removeError, setRemoveError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const waiting = await listWaitingEntries(rt.db, rt.repos)
    const patients = await hydratePatientsById(
      rt.repos,
      waiting.map((e) => e.patientId),
    )
    return { entries: waiting, patients }
  }, [rt])

  // A failed read is an alert, never "nobody is on the waiting list".
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  useRefreshOnSyncApplied(() => void reload())
  const entries = data?.entries ?? null
  const patients = data?.patients ?? new Map<string, Patient>()

  async function removeEntry(entry: WaitlistEntry) {
    const patient = patients.get(entry.patientId)
    setRemoveError(null)
    const agreed = await confirm({
      title: S.waitlist.removeTitle,
      message: patient
        ? `${formatPatientName(patient)} (${patientContactLine(patient)})`
        : S.agenda.unknownPatient,
      confirmLabel: S.waitlist.remove,
      danger: true,
    })
    if (!agreed) return
    try {
      await removeFromWaitlist(rt.db, rt.repos, entry.id, session.ctx)
    } catch (e) {
      setRemoveError(userFacingError(e, S.errors.generic))
    }
    await reload()
  }

  const practitionerNames = new Map(practitioners.map((p) => [p.id, p.name]))
  // An unknown/legacy program id disables the book button below, so this is never silently absent
  // while a booking modal is requested — the entry stays visible and removable either way.
  const bookingProgram = bookingEntry ? getProgram(bookingEntry.programId) : undefined

  return (
    <>
      <Card className="overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-ink">
            {entries == null ? (
              <span className="inline-block h-4 w-36 animate-pulse rounded-sm bg-line/50" aria-hidden />
            ) : (
              S.waitlist.count(entries.length)
            )}
          </p>
          <Button className="px-3 py-1 text-sm" onPress={() => setAdding(true)}>
            {S.waitlist.add}
          </Button>
        </div>

        {removeError ? (
          <p className="mt-3 text-sm text-alert" role="alert">
            {removeError}
          </p>
        ) : null}
        {loadError ? (
          <p className="mt-3 text-sm text-alert" role="alert">
            {loadError}
          </p>
        ) : entries == null ? (
          <ListSkeleton rows={3} className="mt-3" />
        ) : entries.length === 0 ? (
          <EmptyState
            className="mt-3"
            icon={<ClipboardList size={22} aria-hidden />}
            title={S.waitlist.empty}
          />
        ) : (
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {entries.map((e) => {
              const patient = patients.get(e.patientId)
              const program = getProgram(e.programId)
              // What the patient waits for, in the desk's word: the motive, else the programme.
              const waitsFor =
                motives.find((m) => m.id === e.motiveId)?.label ?? program?.frLabel ?? e.programId
              const preferred = e.practitionerId
                ? practitionerNames.get(e.practitionerId)
                : S.waitlist.anyPractitioner
              return (
                <li key={e.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-ink">
                      {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
                    </p>
                    {patient ? (
                      <p className="text-sm break-words text-ink tabular-nums">
                        {patientContactLine(patient)}
                      </p>
                    ) : null}
                    <p className="break-words text-xs text-muted">
                      {[waitsFor, preferred, e.note].filter(Boolean).join(' · ')}
                    </p>
                    <p className="text-xs text-muted">
                      {S.waitlist.since(formatDayLong(recordedCalendarDay(e.createdAt)))}
                      {e.desiredFrom
                        ? ` · ${S.waitlist.notBefore(formatDayLong(recordedCalendarDay(e.desiredFrom)))}`
                        : ''}
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    className="px-3 py-1 text-sm"
                    onPress={() => void removeEntry(e)}
                  >
                    {S.waitlist.remove}
                  </Button>
                  <Button
                    className="px-3 py-1 text-sm"
                    isDisabled={getProgram(e.programId) == null}
                    onPress={() => setBookingEntry(e)}
                  >
                    {S.waitlist.book}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {adding ? (
        <AddToWaitlistModal
          rt={rt}
          session={session}
          practitioners={practitioners}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false)
            void reload()
          }}
        />
      ) : null}

      {bookingEntry && bookingProgram ? (
        <BookAppointmentModal
          program={bookingProgram}
          practitioners={practitioners}
          defaultPractitionerId={defaultPractitionerId(
            practitioners,
            session.user.id,
            bookingEntry.practitionerId,
          )}
          defaultDate={laterOf(todayLocalIso(), bookingEntry.desiredFrom)}
          defaultAppointmentType={bookingEntry.appointmentType}
          defaultMotiveId={bookingEntry.motiveId}
          onClose={() => setBookingEntry(null)}
          onFindConflicts={(date, time, practitionerId, durationMinutes, resourceId) =>
            slotConflictViews(rt, date, time, practitionerId, durationMinutes, resourceId, { pending })
          }
          motives={motives}
          onFindNextFree={findNextFree}
          onSubmit={async (draft) => {
            await bookWaitlistEntry(rt, session, bookingEntry, draft)
            setBookingEntry(null)
            await reload()
            onChanged()
          }}
        />
      ) : null}
    </>
  )
}

/** The later of two 'YYYY-MM-DD' dates (the second may be absent). */
function laterOf(a: string, b: string | undefined): string {
  return b != null && b > a ? b : a
}

/**
 * Books an appointment for a waiting entry and marks the entry `booked` with the appointment as
 * its trace. A recurring draft books the whole series; the FIRST occurrence is the trace.
 *
 * The appointment (or series) id comes from the entry, and marking booked is last: a cut after the
 * booking leaves the entry waiting, and doing it again finds the same appointment instead of a
 * second one.
 */
export async function bookWaitlistEntry(
  rt: AppRuntime,
  session: Session,
  entry: WaitlistEntry,
  draft: BookAppointmentDraft,
): Promise<void> {
  const current = await rt.repos.waitlistEntries.get(entry.id)
  if (current?.status === 'booked' && current.bookedAppointmentId) return

  const scheduledStart = `${draft.date}T${draft.time}:00`
  const shared = {
    patientId: entry.patientId,
    programId: entry.programId,
    scheduledStart,
    durationMinutes: draft.durationMinutes,
    appointmentType: draft.appointmentType || entry.appointmentType,
    motiveId: draft.motiveId,
    reason: draft.reason,
    practitionerId: draft.practitionerId,
    resourceId: draft.resourceId,
  }
  let booked
  if (draft.recurrence) {
    const seriesId = await deterministicUuid(session.ctx.siteId, 'waitlist-series', entry.id)
    booked = (
      await createRecurringAppointments(
        rt.db,
        rt.repos,
        { ...shared, seriesId },
        draft.recurrence,
        session.ctx,
      )
    )[0]
  } else {
    const id = await deterministicUuid(session.ctx.siteId, 'waitlist-booking', entry.id)
    const existing = await rt.repos.appointments.getIncludingDeleted(id)
    booked =
      existing && existing.deletedAt == null
        ? existing
        : await createAppointment(rt.db, rt.repos, { ...shared, id }, session.ctx)
  }
  if (!booked) throw new Error('Waitlist booking produced no appointment')
  await markWaitlistBooked(rt.db, rt.repos, entry.id, booked.id, session.ctx)
}

/** Register a patient on the waiting list: patient search, program, optional preferences. */
function AddToWaitlistModal({
  rt,
  session,
  practitioners,
  onClose,
  onAdded,
}: {
  rt: AppRuntime
  session: Session
  practitioners: readonly User[]
  onClose: () => void
  onAdded: () => void
}) {
  const [patient, setPatient] = useState<Patient | null>(null)
  const [query, setQuery] = useState('')
  const found = usePatientQuickSearch(rt, query, patient !== null)
  const [programs, setPrograms] = useState<ProgramDef[]>([])
  const [programId, setProgramId] = useState<ProgramId | ''>('')
  // A facility with motives registers what the patient waits FOR — a motive, as at booking — and
  // the motive decides the programme; before motives, the programme is asked.
  const { motives, ready: motivesRead } = useBookingMotives(rt)
  const [motiveId, setMotiveId] = useState('')
  const motive = motives.find((m) => m.id === motiveId) ?? motives[0]
  const byMotive = motivesRead && motives.length > 0
  const [practitionerId, setPractitionerId] = useState('')
  const [desiredFrom, setDesiredFrom] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadPrograms = useCallback(async () => {
    const site = await loadSite(rt.db)
    const enabled = enabledPrograms(site?.enabledPrograms)
    setPrograms(enabled)
    // General medicine when the site offers it: a waiting list is not antenatal care by default.
    const general = enabled.find((p) => p.id === 'general-medicine')
    setProgramId((prev) => (prev !== '' ? prev : ((general ?? enabled[0])?.id ?? '')))
  }, [rt])

  useLoadEffect(loadPrograms)

  async function submit() {
    if (!patient || (!byMotive && programId === '')) return
    setBusy(true)
    setError(null)
    try {
      await addToWaitlist(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          ...(byMotive && motive
            ? {
                programId: motiveProgramId(motive),
                motiveId: motive.id,
                ...(motive.legacyTypeId ? { appointmentType: motive.legacyTypeId } : {}),
              }
            : { programId: programId }),
          practitionerId: practitionerId || undefined,
          desiredFrom: desiredFrom || undefined,
          note: note.trim() || undefined,
        },
        session.ctx,
      )
      onAdded()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalShell
      onClose={onClose}
      title={S.waitlist.addTitle}
      description={patient ? formatPatientName(patient) : S.agenda.bookPickPatient}
    >
      {!patient ? (
        <PatientPicker
          label={S.agenda.searchPatient}
          query={query}
          onQuery={setQuery}
          found={found}
          onPick={setPatient}
        />
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          {byMotive && motive ? (
            <NativeSelect
              label={S.appointment.motive}
              value={motive.id}
              onChange={(e) => setMotiveId(e.target.value)}
              isRequired
            >
              {motives.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </NativeSelect>
          ) : (
            <NativeSelect
              label={S.agenda.bookPickProgram}
              value={programId}
              onChange={(e) => setProgramId(e.target.value as ProgramId)}
              isRequired
            >
              {programs.map((prog) => (
                <option key={prog.id} value={prog.id}>
                  {prog.frLabel}
                </option>
              ))}
            </NativeSelect>
          )}
          <NativeSelect
            label={S.appointment.practitioner}
            value={practitionerId}
            onChange={(e) => setPractitionerId(e.target.value)}
          >
            <option value="">{S.waitlist.anyPractitioner}</option>
            {practitioners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
          <DateField label={S.waitlist.desiredFrom} value={desiredFrom} onChange={setDesiredFrom} />
          <Field label={S.waitlist.note} value={note} onChange={setNote} />
          {error ? (
            <p className="text-sm text-alert" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2 border-t border-line pt-3">
            <Button
              type="submit"
              isDisabled={busy || !motivesRead || (!byMotive && programId === '')}
              className="flex-1"
            >
              {busy ? S.common.loading : S.waitlist.add}
            </Button>
            <Button type="button" variant="secondary" onPress={onClose}>
              {S.common.cancel}
            </Button>
          </div>
        </form>
      )}
    </ModalShell>
  )
}
