import { useCallback, useState, type FormEvent } from 'react'
import { Link2 } from 'lucide-react'
import { minutesBetween, type StaffBooking } from '@kenelafia/api-contract'
import type { AdministrativeGender, Patient, VisitMotive } from '@kenelafia/domain/entities'
import { Alert, Button, Card, DateField, ModalShell, NativeSelect } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { useLoadable } from '@/ui/common/useLoadable'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { formatPatientName } from '@kenelafia/domain/patientDisplay'
import { attachPending, AttachError } from '@/booking/attach'
import type { BookingChart } from '@/booking/materialize'
import { bookingPatientName, chartMismatches, type ChartMismatch } from '@/booking/pendingBookings'
import { listMotives } from '@/repo/visitMotives'
import { genderLabel, patientAgeLine } from '@/ui/patient/patientLabels'
import { slotConflictViews } from '@/ui/appointment/slotConflicts'
import { formatDayMedium } from './agendaFormat'

const GENDERS: readonly AdministrativeGender[] = ['female', 'male', 'other', 'unknown']

/** Every motive, archived ones included: a booking names the motive it was made for. */
function useAllMotives(rt: AppRuntime): readonly VisitMotive[] | null {
  const load = useCallback(() => listMotives(rt.repos, { includeArchived: true }), [rt])
  return useLoadable(load).data
}

/**
 * Public bookings waiting for a chart. Suggestions come from the same matcher as registration:
 * they are proposals, and only a press creates or links a patient. A booking made without a birth
 * date asks the desk for it before a chart is created: the patient gave only a name and a phone
 * number online. The list itself is the agenda's (`usePendingBookings`), which also shows each
 * booking in the day it falls on.
 */
export function BookingAttachPanel({
  rt,
  session,
  siteId,
  bookings,
  practitionerNames,
  onAttached,
}: {
  rt: AppRuntime
  session: Session
  siteId: string
  bookings: readonly StaffBooking[]
  practitionerNames: ReadonlyMap<string, string>
  onAttached: () => void
}) {
  const motives = useAllMotives(rt)
  if (bookings.length === 0 || motives === null) return null
  return (
    <Card title={S.booking.attachTitle} icon={<Link2 size={18} aria-hidden />}>
      <p className="mb-3 text-sm text-muted">{S.booking.attachHint}</p>
      <ul className="flex flex-col gap-3">
        {bookings.map((booking) => (
          <li key={booking.id} className="rounded-md border border-line px-3 py-3">
            <PendingBookingCard
              rt={rt}
              session={session}
              siteId={siteId}
              booking={booking}
              motives={motives}
              practitionerNames={practitionerNames}
              onAttached={onAttached}
            />
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** One booking to attach, opened from its row in the day or from its confirmation code. */
export function AttachBookingModal({
  rt,
  session,
  siteId,
  booking,
  practitionerNames,
  onClose,
  onAttached,
}: {
  rt: AppRuntime
  session: Session
  siteId: string
  booking: StaffBooking
  practitionerNames: ReadonlyMap<string, string>
  onClose: () => void
  onAttached: () => void
}) {
  const motives = useAllMotives(rt)
  return (
    <ModalShell onClose={onClose} title={S.booking.attachDialogTitle} size="lg">
      {motives === null ? null : (
        <PendingBookingCard
          rt={rt}
          session={session}
          siteId={siteId}
          booking={booking}
          motives={motives}
          practitionerNames={practitionerNames}
          onAttached={() => {
            onAttached()
            onClose()
          }}
        />
      )}
    </ModalShell>
  )
}

function mismatchWord(mismatch: ChartMismatch): string {
  if (mismatch === 'given') return S.booking.attachMismatchGiven
  if (mismatch === 'gender') return S.booking.attachMismatchGender
  return S.booking.attachMismatchBirthDate
}

/** What tells two charts apart at a glance: sex, age, record number. */
function chartFacts(patient: Patient): string {
  return [genderLabel(patient.gender), patientAgeLine(patient), patient.readableId]
    .filter(Boolean)
    .join(' · ')
}

function PendingBookingCard({
  rt,
  session,
  siteId,
  booking,
  motives,
  practitionerNames,
  onAttached,
}: {
  rt: AppRuntime
  session: Session
  siteId: string
  booking: StaffBooking
  motives: readonly VisitMotive[]
  practitionerNames: ReadonlyMap<string, string>
  onAttached: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [completing, setCompleting] = useState(false)
  /** A chart that contradicts the booking: the desk confirms in a second press. */
  const [confirming, setConfirming] = useState<string | null>(null)
  const identity = booking.identity

  // The desk may have booked someone on this time since the patient booked it online.
  const loadClashes = useCallback(
    () =>
      slotConflictViews(
        rt,
        booking.start.slice(0, 10),
        booking.start.slice(11, 16),
        booking.practitionerId,
        minutesBetween(booking.start, booking.end),
        undefined,
      ),
    [rt, booking.start, booking.end, booking.practitionerId],
  )
  const clashes = useLoadable(loadClashes).data ?? []

  const attach = async (chart: BookingChart) => {
    setBusy(true)
    setError(null)
    try {
      await attachPending(rt, session, siteId, booking, chart, motives)
      onAttached()
    } catch (err) {
      setError(
        err instanceof AttachError && err.code === 'taken'
          ? S.booking.attachTaken
          : S.booking.attachFailed,
      )
    } finally {
      setBusy(false)
    }
  }

  const createChart = () => {
    if (identity.birthDate) {
      void attach({ kind: 'new', birthDate: identity.birthDate, gender: identity.gender ?? 'unknown' })
    } else {
      setCompleting(true)
    }
  }

  const when = `${formatDayMedium(booking.start.slice(0, 10))} ${booking.start.slice(11, 16)}`
  const clinician = practitionerNames.get(booking.practitionerId)
  const facts = [
    motives.find((m) => m.id === booking.motiveId)?.label,
    booking.returning ? S.booking.attachReturning : S.booking.attachNewPatient,
    booking.smsReminders ? S.booking.attachSmsAsked : undefined,
  ].filter((f): f is string => Boolean(f))
  // Booked for a relative, the number is the booker's: it would point at their own chart.
  const suggestions = rt.patientIndex
    .findDuplicates({
      family: identity.family,
      given: [identity.given],
      birthDate: identity.birthDate,
      birthDatePrecision: 'day',
      gender: identity.gender,
      phone: identity.bookedBy ? undefined : identity.phone,
    })
    .slice(0, 3)

  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium text-ink">
        {bookingPatientName(identity)} · {when}
        {clinician ? ` · ${clinician}` : ''}
      </p>
      <p className="text-sm text-ink">{facts.join(' · ')}</p>
      {identity.bookedBy ? (
        <p className="text-sm text-ink">
          {fmt(S.booking.attachBookedBy, {
            name: `${identity.bookedBy.given} ${identity.bookedBy.family}`,
          })}
        </p>
      ) : null}
      {identity.reason ? (
        <p className="text-sm text-muted">{fmt(S.booking.attachReason, { reason: identity.reason })}</p>
      ) : null}
      <p className="text-xs text-muted">
        {identity.phone} · {fmt(S.booking.attachCode, { code: booking.confirmationCode })}
      </p>
      {clashes.length > 0 ? (
        <Alert tone="warn" role="status">
          <p className="font-medium">{S.appointment.conflictTitle(clashes.length)}</p>
          <ul className="mt-1 list-disc pl-4">
            {clashes.map((c, i) => (
              <li key={`${c.time}-${i}`}>
                <span className="tabular-nums">{c.time}</span> — {c.label}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-sm text-alert">
          {error}
        </p>
      ) : null}
      <ul className="mt-2 flex flex-col gap-2">
        {suggestions.map(({ patient }) => {
          const mismatches = chartMismatches(identity, patient)
          const name = formatPatientName(patient)
          return (
            <li key={patient.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {mismatches.length === 0 || confirming === patient.id ? (
                <Button
                  variant="secondary"
                  className="px-3 py-2 text-sm"
                  isDisabled={busy}
                  onPress={() => void attach({ kind: 'existing', patientId: patient.id })}
                >
                  {busy
                    ? S.booking.attachBusy
                    : fmt(mismatches.length === 0 ? S.booking.attachLink : S.booking.attachAnyway, {
                        name,
                      })}
                </Button>
              ) : (
                // Not one press away: the desk first reads why it may be someone else.
                <Button
                  variant="quiet"
                  className="px-3 py-2 text-sm"
                  isDisabled={busy}
                  onPress={() => setConfirming(patient.id)}
                >
                  {name}
                </Button>
              )}
              <span className="text-sm text-muted">
                {S.booking.attachCandidateFacts(chartFacts(patient))}
              </span>
              {mismatches.length > 0 ? (
                <span className="basis-full text-sm text-warn">
                  {S.booking.attachMismatch(mismatches.map(mismatchWord).join(', '))}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      <div className="mt-2">
        <Button className="px-3 py-2 text-sm" isDisabled={busy} onPress={createChart}>
          {busy ? S.booking.attachBusy : S.booking.attachCreate}
        </Button>
      </div>
      {completing ? (
        <CompleteChartModal
          booking={booking}
          onClose={() => setCompleting(false)}
          onCreate={(birthDate, gender) => {
            setCompleting(false)
            void attach({ kind: 'new', birthDate, gender })
          }}
        />
      ) : null}
    </div>
  )
}

/** What a chart needs that the patient did not give online: the birth date, and the sex. */
function CompleteChartModal({
  booking,
  onClose,
  onCreate,
}: {
  booking: StaffBooking
  onClose: () => void
  onCreate: (birthDate: string, gender: AdministrativeGender) => void
}) {
  const [birthDate, setBirthDate] = useState('')
  const [gender, setGender] = useState<AdministrativeGender>(booking.identity.gender ?? 'unknown')
  const [error, setError] = useState<string | null>(null)
  const name = bookingPatientName(booking.identity)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
      setError(S.booking.attachBirthDateRequired)
      return
    }
    onCreate(birthDate, gender)
  }

  return (
    <ModalShell onClose={onClose} title={fmt(S.booking.attachCompleteTitle, { name })}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm text-muted">{S.booking.attachCompleteHint}</p>
        <DateField
          label={S.patient.birthDate}
          value={birthDate}
          onChange={setBirthDate}
          isRequired
          validationBehavior="aria"
          errorMessage={error ?? undefined}
          autoFocus
        />
        <NativeSelect
          label={S.patient.gender}
          value={gender}
          onChange={(e) => setGender(e.target.value as AdministrativeGender)}
        >
          {GENDERS.map((g) => (
            <option key={g} value={g}>
              {genderLabel(g)}
            </option>
          ))}
        </NativeSelect>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={onClose}>
            {S.common.cancel}
          </Button>
          <Button type="submit">{S.booking.attachCreate}</Button>
        </div>
      </form>
    </ModalShell>
  )
}
