import { useCallback, useEffect, useRef, useState } from 'react'
import {
  cliniciansFor,
  motivesFor,
  type AcceptedBooking,
  type AccountProfile,
  type AvailableSlot,
  type BookingIdentity,
  type PublicBookingCatalog,
  type PublicMotive,
} from '@kenelafia/api-contract'
import type { BookingApi } from './api'
import { BookingApiError } from './api'
import { Confirmation, placeOf } from './Confirmation'
import { errorText } from './errors'
import { clockTime, languageName, longDay, motiveDetail, priceText, specialtyLabel } from './format'
import { EMPTY_IDENTITY, IdentityForm, type IdentityDraft } from './IdentityForm'
import { SlotPicker } from './SlotPicker'
import { accountSession } from './account'
import { AccountIdentity, type Who } from './AccountPeople'
import { managePath, profilePath } from './route'
import { P, fmt } from './strings'
import { Choice, Notice, PrimaryButton, QuietButton } from './ui'

type Step = 'returning' | 'motive' | 'clinician' | 'slot' | 'identity' | 'recap'

interface Draft {
  returning?: boolean
  motive?: PublicMotive
  /** `null`: the first clinician free. */
  clinicianId?: string | null
  slot?: AvailableSlot
  identityDraft: IdentityDraft
  identity?: BookingIdentity
  smsReminders: boolean
  /** Which of the signed-in account's people the visit is for; `null`, someone else. */
  profileId?: string | null
  /** The answer to "who is this appointment for?" when the account keeps people. */
  who?: Who
}

const EMPTY: Draft = { identityDraft: EMPTY_IDENTITY, smsReminders: false }

/**
 * Booking funnel, one question per step. Each step is a history entry so Back keeps answers.
 */
export function BookingFunnel({ api, catalog }: { api: BookingApi; catalog: PublicBookingCatalog }) {
  const [step, setStep] = useState<Step>('returning')
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [booked, setBooked] = useState<AcceptedBooking | null>(null)
  const [profiles, setProfiles] = useState<AccountProfile[]>([])
  /** The day whose time was taken meanwhile: the times reopen on it, not on today. */
  const [retryDay, setRetryDay] = useState<string | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const motiveId = draft.motive?.id
  const clinicianId = draft.clinicianId ?? undefined
  const returning = draft.returning === true
  const loadWeek = useCallback(
    (from: string) =>
      api.availability({ motiveId: motiveId ?? '', clinicianId, from, days: 7, returning }),
    [api, motiveId, clinicianId, returning],
  )

  const motives = motivesFor(catalog.motives, draft.returning === true)
  const clinicians = draft.motive ? cliniciansFor(catalog, draft.motive, draft.returning === true) : []
  const steps: Step[] = [
    'returning',
    'motive',
    ...(clinicians.length > 1 ? (['clinician'] as const) : []),
    'slot',
    'identity',
    'recap',
  ]

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const back = (event.state as { step?: Step } | null)?.step ?? 'returning'
      setNotice(null)
      setStep(back)
    }
    window.addEventListener('popstate', onPop)
    window.history.replaceState({ step: 'returning' }, '')
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    heading.current?.focus()
  }, [step, booked])

  useEffect(() => {
    let live = true
    void api.profiles().then((people) => {
      if (live) setProfiles(people)
    })
    return () => {
      live = false
    }
  }, [api])

  function go(next: Step, patch: Partial<Draft> = {}) {
    setDraft((d) => ({ ...d, ...patch }))
    setNotice(null)
    window.history.pushState({ step: next }, '')
    setStep(next)
  }

  function chooseMotive(motive: PublicMotive) {
    const taking = cliniciansFor(catalog, motive, draft.returning === true)
    if (taking.length > 1) go('clinician', { motive, clinicianId: undefined, slot: undefined })
    else go('slot', { motive, clinicianId: taking[0]?.id ?? null, slot: undefined })
  }

  async function confirm() {
    if (!draft.motive || !draft.slot || !draft.identity) return
    setBusy(true)
    setNotice(null)
    try {
      const accepted = await api.book({
        motiveId: draft.motive.id,
        ...(draft.clinicianId ? { clinicianId: draft.clinicianId } : {}),
        start: draft.slot.start,
        returning: draft.returning === true,
        smsReminders: draft.smsReminders,
        identity: draft.identity,
        ...(draft.profileId ? { profileId: draft.profileId } : {}),
      })
      // Replace history with the manage URL so Back/reload cannot book twice.
      window.history.replaceState({ step: 'recap' }, '', managePath(accepted.manageToken))
      setBooked(accepted)
    } catch (err) {
      const code = err instanceof BookingApiError ? err.code : 'failed'
      if (code === 'booking.slot_taken' || code === 'booking.unavailable') {
        setRetryDay(draft.slot.start.slice(0, 10))
        setDraft((d) => ({ ...d, slot: undefined }))
        setStep('slot')
      }
      if (code === 'ecosystem.profile_not_found') {
        // Profile gone meanwhile — ask again who the visit is for.
        setProfiles((people) => people.filter((p) => p.id !== draft.profileId))
        setDraft((d) => ({ ...d, profileId: null, who: undefined }))
        setStep('identity')
      }
      setNotice(errorText(code))
    } finally {
      setBusy(false)
    }
  }

  if (booked) return <Confirmation catalog={catalog} booking={booked} />

  const index = steps.indexOf(step)
  const clinicianName = (id: string | null | undefined) =>
    id ? catalog.clinicians.find((c) => c.id === id)?.name : undefined
  const questions: Record<Step, string> = {
    returning: P.returningQuestion,
    motive: P.motiveQuestion,
    clinician: P.clinicianQuestion,
    slot: P.slotQuestion,
    identity: P.identityQuestion,
    recap: P.recapTitle,
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="booking-step">
      <div className="flex items-center justify-between gap-2">
        {index > 0 ? (
          <QuietButton onClick={() => window.history.back()}>‹ {P.back}</QuietButton>
        ) : (
          <a
            href={profilePath(catalog.siteId)}
            className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-medium text-ink no-underline underline-offset-2 hover:underline"
          >
            ‹ {P.backToFacility}
          </a>
        )}
        <p className="text-sm text-muted">{fmt(P.stepOf, { n: index + 1, total: steps.length })}</p>
      </div>
      <h2
        id="booking-step"
        ref={heading}
        tabIndex={-1}
        className="text-xl font-semibold text-ink outline-none"
      >
        {questions[step]}
      </h2>
      {notice ? <Notice tone="error">{notice}</Notice> : null}

      {step === 'returning' ? (
        <div className="flex flex-col gap-2">
          <Choice title={P.returningYes} onClick={() => go('motive', { returning: true })} />
          <Choice title={P.returningNo} onClick={() => go('motive', { returning: false })} />
        </div>
      ) : null}

      {step === 'motive' ? (
        <div className="flex flex-col gap-2">
          {motives.map((motive) => (
            <Choice
              key={motive.id}
              title={motive.label}
              aside={motiveDetail(motive, catalog.currency)}
              onClick={() => chooseMotive(motive)}
            />
          ))}
          {motives.length === 0 ? <Notice tone="info">{P.nothingOnline}</Notice> : null}
        </div>
      ) : null}

      {step === 'clinician' ? (
        <div className="flex flex-col gap-2">
          <Choice
            title={P.firstAvailable}
            detail={P.firstAvailableHint}
            onClick={() => go('slot', { clinicianId: null, slot: undefined })}
          />
          {clinicians.map((clinician) => (
            <Choice
              key={clinician.id}
              title={clinician.name}
              detail={
                [
                  specialtyLabel(clinician.specialty),
                  clinician.languages.length > 0
                    ? fmt(P.speaks, { languages: clinician.languages.map(languageName).join(', ') })
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              onClick={() => go('slot', { clinicianId: clinician.id, slot: undefined })}
            />
          ))}
        </div>
      ) : null}

      {step === 'slot' && draft.motive ? (
        <SlotPicker load={loadWeek} startDay={retryDay} onPick={(slot) => go('identity', { slot })} />
      ) : null}

      {step === 'identity' ? (
        profiles.length > 0 ? (
          <AccountIdentity
            profiles={profiles}
            initialWho={draft.who}
            initialDraft={draft.identityDraft}
            onSubmit={(identityDraft, identity, who, profileId) =>
              go('recap', { identityDraft, identity, who, profileId })
            }
          />
        ) : (
          <IdentityForm
            initial={draft.identityDraft}
            onSubmit={(identityDraft, identity) =>
              go('recap', { identityDraft, identity, profileId: null })
            }
          />
        )
      ) : null}

      {step === 'recap' && draft.motive && draft.slot && draft.identity ? (
        <div className="flex flex-col gap-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
            <dt className="text-muted">{P.recapMotive}</dt>
            <dd className="text-ink">{draft.motive.label}</dd>
            <dt className="text-muted">{P.recapClinician}</dt>
            <dd className="text-ink">{clinicianName(draft.clinicianId) ?? P.firstAvailable}</dd>
            <dt className="text-muted">{P.recapWhen}</dt>
            <dd className="text-ink first-letter:uppercase">
              {fmt(P.doneWhen, {
                date: longDay(draft.slot.start.slice(0, 10)),
                time: clockTime(draft.slot.start),
              })}
            </dd>
            <dt className="text-muted">{P.recapWhere}</dt>
            <dd className="text-ink">{placeOf(catalog)}</dd>
            {draft.motive.priceXof !== undefined ? (
              <>
                <dt className="text-muted">{P.recapPrice}</dt>
                <dd className="text-ink">{priceText(draft.motive.priceXof, catalog.currency)}</dd>
              </>
            ) : null}
            <dt className="text-muted">{P.recapFor}</dt>
            <dd className="text-ink">
              {draft.identity.bookedBy
                ? `${draft.identity.given} ${draft.identity.family}`
                : `${draft.identity.given} ${draft.identity.family} · ${draft.identity.phone}`}
            </dd>
            {draft.identity.bookedBy ? (
              <>
                <dt className="text-muted">{P.recapBookedBy}</dt>
                <dd className="text-ink">
                  {draft.identity.bookedBy.given} {draft.identity.bookedBy.family} ·{' '}
                  {draft.identity.phone}
                </dd>
              </>
            ) : null}
          </dl>
          {draft.motive.instructions ? (
            <div className="flex flex-col gap-1 rounded-md bg-fill px-4 py-3">
              <p className="font-medium text-ink">{P.instructionsTitle}</p>
              <p className="whitespace-pre-line text-ink">{draft.motive.instructions}</p>
            </div>
          ) : null}
          <label className="flex min-h-11 items-start gap-3 text-base text-ink">
            <input
              type="checkbox"
              checked={draft.smsReminders}
              onChange={(e) => setDraft((d) => ({ ...d, smsReminders: e.target.checked }))}
              className="mt-1 size-5 accent-accent"
            />
            {fmt(P.smsReminders, { phone: draft.identity.phone })}
          </label>
          {accountSession() ? <p className="text-sm text-muted">{P.inYourAccount}</p> : null}
          <PrimaryButton disabled={busy} onClick={() => void confirm()}>
            {busy ? P.confirming : P.confirm}
          </PrimaryButton>
        </div>
      ) : null}
    </section>
  )
}
