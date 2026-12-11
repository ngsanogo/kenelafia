import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { AvailableSlot, ManagedAppointment } from '@kenelafia/api-contract'
import { BookingApiError, type ManageApi } from './api'
import { CodeCard, ReachFacility, downloadEvent } from './Confirmation'
import { canRetry, errorText } from './errors'
import { clockTime, longDay } from './format'
import { PrivacyFooter } from './PrivacyFooter'
import { PublicChrome } from './PublicChrome'
import { bookingPath, directorySearchPath } from './route'
import { SlotPicker } from './SlotPicker'
import { P, fmt } from './strings'
import { ButtonLink, Notice, PrimaryButton, QuietButton, SecondaryButton } from './ui'

type Mode =
  | { kind: 'view' }
  /** `day`: reopen the picker on the day whose slot was just taken. */
  | { kind: 'move'; day?: string }
  | { kind: 'confirm-move'; slot: AvailableSlot }
  | { kind: 'confirm-cancel' }

function when(wall: string): string {
  return fmt(P.doneWhen, { date: longDay(wall.slice(0, 10)), time: clockTime(wall) })
}

/**
 * `/r/<token>`: until cutoff, move (same clinician) or cancel. Desk-held changes show as pending
 * until the desk applies them; the slot is freed or held immediately.
 */
export function ManagePage({ api }: { api: ManageApi | null }) {
  const [appointment, setAppointment] = useState<ManagedAppointment | null>(null)
  const [error, setError] = useState<string | null>(api ? null : 'manage.not_found')
  const [notice, setNotice] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>({ kind: 'view' })
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [stopped, setStopped] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const cancelDialog = useRef<HTMLDivElement>(null)
  const earlierHintId = useId()

  useEffect(() => {
    document.title = P.manage.title
  }, [])

  useEffect(() => {
    if (!api) return
    let current = true
    setError(null)
    api
      .view()
      .then((answer) => {
        if (current) setAppointment(answer)
      })
      .catch((err: unknown) => {
        if (current) setError(err instanceof BookingApiError ? err.code : 'failed')
      })
    return () => {
      current = false
    }
  }, [api, attempt])

  useEffect(() => {
    if (mode.kind === 'confirm-cancel') {
      cancelDialog.current?.querySelector('button')?.focus()
      return
    }
    heading.current?.focus()
  }, [mode.kind])

  const loadWeek = useCallback((from: string) => (api as ManageApi).availability(from), [api])

  async function act(change: () => Promise<ManagedAppointment>) {
    const lost = mode.kind === 'confirm-move' ? mode.slot.start.slice(0, 10) : undefined
    setBusy(true)
    setNotice(null)
    try {
      setAppointment(await change())
      setMode({ kind: 'view' })
    } catch (err) {
      const code = err instanceof BookingApiError ? err.code : 'failed'
      setNotice(errorText(code))
      setMode(code === 'booking.slot_taken' ? { kind: 'move', day: lost } : { kind: 'view' })
    } finally {
      setBusy(false)
    }
  }

  const pending = appointment?.pending
  const headingText =
    mode.kind === 'move' || mode.kind === 'confirm-move'
      ? P.manage.moveQuestion
      : pending?.kind === 'move'
        ? P.manage.pendingMoveTitle
        : pending?.kind === 'cancel'
          ? P.manage.pendingCancelTitle
          : appointment
            ? P.manage.status[appointment.status]
            : ''
  // Pending move: show the requested time, not the old one.
  const shown = pending?.kind === 'move' ? pending : appointment

  return (
    <PublicChrome>
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted">{P.manage.title}</p>
        <h1 className="text-2xl font-semibold text-ink">{appointment?.siteName ?? ' '}</h1>
        {appointment && (appointment.address || appointment.city) ? (
          <p className="text-muted">
            {[appointment.address, appointment.city].filter(Boolean).join(', ')}
          </p>
        ) : null}
        {appointment ? <ReachFacility place={appointment} /> : null}
      </header>

      {error ? (
        <div className="flex flex-col gap-3">
          <Notice tone="error">{errorText(error)}</Notice>
          {api && canRetry(error) ? (
            <SecondaryButton onClick={() => setAttempt((n) => n + 1)}>{P.retry}</SecondaryButton>
          ) : (
            <ButtonLink tone="secondary" href={directorySearchPath({})}>
              {P.directory.title}
            </ButtonLink>
          )}
        </div>
      ) : !appointment || !shown ? (
        <p className="text-muted">{P.loading}</p>
      ) : (
        <section className="flex flex-col gap-5" aria-labelledby="manage-heading">
          <div className="flex flex-col gap-1">
            <h2
              id="manage-heading"
              ref={heading}
              tabIndex={-1}
              className="text-xl font-semibold text-ink outline-none"
            >
              {headingText}
            </h2>
            <p className="text-lg text-ink first-letter:uppercase">{when(shown.start)}</p>
            {pending?.kind === 'move' ? (
              <p className="text-sm text-muted">
                {fmt(P.manage.pendingMoveFrom, { when: when(appointment.start) })}
              </p>
            ) : null}
            <p className="text-ink">
              {[appointment.motiveLabel, fmt(P.doneWith, { name: appointment.clinicianName })]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          {notice ? <Notice tone="error">{notice}</Notice> : null}
          {pending?.kind === 'cancel' ? <Notice tone="info">{P.manage.pendingCancel}</Notice> : null}
          {pending?.kind === 'move' ? <Notice tone="info">{P.manage.pendingMove}</Notice> : null}

          {appointment.status === 'booked' && pending?.kind !== 'cancel' && mode.kind === 'view' ? (
            <CodeCard code={appointment.confirmationCode} />
          ) : null}

          {mode.kind === 'move' ? (
            <div className="flex flex-col gap-3">
              <SlotPicker
                load={loadWeek}
                startDay={mode.day}
                onPick={(slot) => setMode({ kind: 'confirm-move', slot })}
              />
              <SecondaryButton onClick={() => setMode({ kind: 'view' })}>
                {P.manage.keep}
              </SecondaryButton>
            </div>
          ) : null}

          {mode.kind === 'confirm-move' ? (
            <div className="flex flex-col gap-3 rounded-md border border-line px-4 py-3">
              <p className="text-ink first-letter:uppercase">
                {fmt(P.manage.moveConfirm, {
                  date: longDay(mode.slot.start.slice(0, 10)),
                  time: clockTime(mode.slot.start),
                })}
              </p>
              <PrimaryButton
                disabled={busy}
                onClick={() => void act(() => (api as ManageApi).move(mode.slot.start))}
              >
                {busy ? P.manage.moving : P.manage.moveYes}
              </PrimaryButton>
              <SecondaryButton disabled={busy} onClick={() => setMode({ kind: 'move' })}>
                {P.back}
              </SecondaryButton>
            </div>
          ) : null}

          {mode.kind === 'confirm-cancel' ? (
            <div
              ref={cancelDialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="cancel-confirm-title"
              className="flex flex-col gap-3 rounded-md border border-line px-4 py-3"
            >
              <p id="cancel-confirm-title" className="text-ink">
                {P.cancelConfirm}
              </p>
              <PrimaryButton disabled={busy} onClick={() => void act(() => (api as ManageApi).cancel())}>
                {busy ? P.cancelling : P.cancelYes}
              </PrimaryButton>
              <SecondaryButton disabled={busy} onClick={() => setMode({ kind: 'view' })}>
                {P.cancelNo}
              </SecondaryButton>
            </div>
          ) : null}

          {mode.kind === 'view' && appointment.status === 'booked' ? (
            <div className="flex flex-col gap-3">
              {appointment.changeUntil ? (
                <>
                  <p className="text-sm text-muted">
                    {fmt(P.manage.changeUntil, {
                      date: longDay(appointment.changeUntil.slice(0, 10)),
                      time: clockTime(appointment.changeUntil),
                    })}
                  </p>
                  <PrimaryButton onClick={() => setMode({ kind: 'move' })}>
                    {P.manage.move}
                  </PrimaryButton>
                  <SecondaryButton onClick={() => setMode({ kind: 'confirm-cancel' })}>
                    {P.manage.cancel}
                  </SecondaryButton>
                  {appointment.earlier ? (
                    <div className="flex flex-col gap-1 rounded-md border border-line px-4 py-3">
                      <label className="flex items-start gap-3 text-ink">
                        <input
                          type="checkbox"
                          className="mt-1 h-5 w-5 shrink-0 accent-accent"
                          checked={appointment.earlier.wanted}
                          disabled={busy}
                          aria-describedby={earlierHintId}
                          onChange={(e) => {
                            const wanted = e.target.checked
                            void act(() => (api as ManageApi).earlier(wanted))
                          }}
                        />
                        {P.manage.earlier}
                      </label>
                      <p id={earlierHintId} className="pl-8 text-sm text-muted">
                        {P.manage.earlierHint}
                      </p>
                    </div>
                  ) : null}
                </>
              ) : !pending ? (
                <p className="text-ink">
                  {appointment.phone
                    ? fmt(P.manage.tooLate, { phone: appointment.phone })
                    : P.manage.tooLateNoPhone}
                </p>
              ) : null}
              {pending?.kind !== 'cancel' ? (
                <SecondaryButton
                  onClick={() =>
                    downloadEvent(
                      {
                        siteId: appointment.siteId,
                        siteName: appointment.siteName,
                        address: appointment.address,
                        city: appointment.city,
                        ...(appointment.timeZone ? { timeZone: appointment.timeZone } : {}),
                      },
                      {
                        confirmationCode: appointment.confirmationCode,
                        start: shown.start,
                        end: shown.end,
                        clinicianName: appointment.clinicianName,
                        motiveLabel: appointment.motiveLabel ?? '',
                        manageToken: (api as ManageApi).token,
                      },
                    )
                  }
                >
                  {P.addToCalendar}
                </SecondaryButton>
              ) : null}
            </div>
          ) : null}

          {mode.kind === 'view' && (appointment.status === 'cancelled' || pending?.kind === 'cancel') ? (
            <ButtonLink tone="primary" href={bookingPath(appointment.siteId)}>
              {P.manage.rebook}
            </ButtonLink>
          ) : null}

          {appointment.instructions && appointment.status === 'booked' ? (
            <div className="flex flex-col gap-1">
              <p className="font-medium text-ink">{P.instructionsTitle}</p>
              <p className="whitespace-pre-line text-ink">{appointment.instructions}</p>
            </div>
          ) : null}
          {mode.kind === 'view' ? (
            stopped ? (
              <Notice tone="info">{P.manage.smsStopped}</Notice>
            ) : (
              <QuietButton
                className="self-start"
                onClick={() =>
                  void (api as ManageApi)
                    .stopMessages()
                    .then(() => setStopped(true))
                    .catch(() => setNotice(P.errors.failed))
                }
              >
                {P.manage.smsStop}
              </QuietButton>
            )
          ) : null}
          {appointment.accessInfo ? (
            <div className="flex flex-col gap-1">
              <p className="font-medium text-ink">{P.accessTitle}</p>
              <p className="whitespace-pre-line text-ink">{appointment.accessInfo}</p>
            </div>
          ) : null}
        </section>
      )}

      <PrivacyFooter
        controller={
          appointment ? [appointment.siteName, appointment.phone].filter(Boolean).join(' · ') : null
        }
      />
    </PublicChrome>
  )
}
