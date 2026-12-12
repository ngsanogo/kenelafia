import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  isDialString,
  isIsoDate,
  isPersonName,
  parseBookingIdentity,
  type BookingGender,
  type BookingIdentity,
} from '@kenelafia/api-contract'
import { typedDateInWords } from './format'
import { P } from './strings'
import { PrimaryButton, TextInput } from './ui'

export interface IdentityDraft {
  forRelative: boolean
  phone: string
  family: string
  given: string
  birthDate: string
  gender: BookingGender | ''
  reason: string
  bookerFamily: string
  bookerGiven: string
}

export const EMPTY_IDENTITY: IdentityDraft = {
  forRelative: false,
  phone: '',
  family: '',
  given: '',
  birthDate: '',
  gender: '',
  reason: '',
  bookerFamily: '',
  bookerGiven: '',
}

type Field = 'phone' | 'family' | 'given' | 'birthDate' | 'bookerFamily' | 'bookerGiven' | 'reason'
type IdentityErrors = Partial<Record<Field, string>>

const REASON_MAX = 200

function identityErrors(draft: IdentityDraft): IdentityErrors {
  const errors: IdentityErrors = {}
  const set = (field: Field, text: string | undefined) => {
    if (text) errors[field] = text
  }
  const name = (value: string, missing: string, invalid: string) => {
    const text = value.trim()
    if (text === '') return missing
    return isPersonName(text) ? undefined : invalid
  }
  const phone = draft.phone.trim()
  set('phone', phone === '' ? P.invalid.phoneMissing : isDialString(phone) ? undefined : P.invalid.phone)
  const birthDate = draft.birthDate.trim()
  if (birthDate === '') {
    // Relative charts need birth date as well as names.
    if (draft.forRelative) set('birthDate', P.invalid.birthDateMissing)
  } else if (!isIsoDate(birthDate)) {
    set('birthDate', P.invalid.birthDate)
  }
  if (draft.forRelative) {
    set('family', name(draft.family, P.invalid.patientFamilyMissing, P.invalid.patientFamily))
    set('given', name(draft.given, P.invalid.patientGivenMissing, P.invalid.patientGiven))
    set('bookerFamily', name(draft.bookerFamily, P.invalid.familyMissing, P.invalid.family))
    set('bookerGiven', name(draft.bookerGiven, P.invalid.givenMissing, P.invalid.given))
  } else {
    set('family', name(draft.family, P.invalid.familyMissing, P.invalid.family))
    set('given', name(draft.given, P.invalid.givenMissing, P.invalid.given))
  }
  if (draft.reason.trim().length > REASON_MAX) set('reason', P.invalid.reason)
  return errors
}

export function identityOf(draft: IdentityDraft): BookingIdentity | null {
  if (Object.keys(identityErrors(draft)).length > 0) return null
  const parsed = parseBookingIdentity({
    phone: draft.phone,
    family: draft.family,
    given: draft.given,
    birthDate: draft.birthDate,
    reason: draft.reason,
    gender: draft.gender || undefined,
    ...(draft.forRelative ? { bookedBy: { family: draft.bookerFamily, given: draft.bookerGiven } } : {}),
  })
  return parsed.ok ? parsed.value : null
}

/**
 * Self: phone + names required; birth/sex/reason stay behind "add details". Relative: patient
 * names + birth date up front; booker gives their names and number.
 */
export function IdentityForm({
  initial,
  onSubmit,
  askForWhom = true,
}: {
  initial: IdentityDraft
  onSubmit: (draft: IdentityDraft, identity: BookingIdentity) => void
  /** False when the page already asked who (account people). */
  askForWhom?: boolean
}) {
  const [draft, setDraft] = useState(initial)
  const [errors, setErrors] = useState<IdentityErrors>({})
  const [refusals, setRefusals] = useState(0)
  const [more, setMore] = useState(Boolean(initial.birthDate || initial.gender || initial.reason))
  const form = useRef<HTMLFormElement>(null)
  const reasonId = useId()
  const reasonErrorId = useId()
  const genderName = useId()
  const forWhomName = useId()

  // Focus first invalid in DOM order after a refused continue.
  useEffect(() => {
    if (refusals > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [refusals])

  // What was said of a field was said of its former value: it goes as soon as that changes.
  const set = (field: keyof IdentityDraft) => (value: string) => {
    setDraft((d) => ({ ...d, [field]: value }))
    setErrors((found) => ({ ...found, [field]: undefined }))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const found = identityErrors(draft)
    const identity = identityOf(draft)
    if (!identity) {
      setErrors(Object.keys(found).length > 0 ? found : { phone: P.errors.failed })
      // Open "add details" when the error is hidden inside it.
      if ((found.birthDate && !draft.forRelative) || found.reason) setMore(true)
      setRefusals((n) => n + 1)
      return
    }
    setErrors({})
    onSubmit(draft, identity)
  }

  const phone = (
    <TextInput
      label={draft.forRelative ? P.bookerPhone : P.phone}
      hint={draft.forRelative ? P.bookerHint : P.phoneHint}
      type="tel"
      inputMode="tel"
      autoComplete="tel"
      required
      value={draft.phone}
      onChange={(e) => set('phone')(e.target.value)}
      error={errors.phone}
    />
  )
  const birthDate = (
    <TextInput
      label={P.birthDate}
      type="date"
      autoComplete={draft.forRelative ? 'off' : 'bday'}
      required={draft.forRelative}
      value={draft.birthDate}
      // The browser reads `04/12` in the order of its own language: say which day it understood.
      hint={typedDateInWords(draft.birthDate)}
      onChange={(e) => set('birthDate')(e.target.value)}
      error={errors.birthDate}
    />
  )

  return (
    <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4">
      {askForWhom ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink">{P.forWhom}</legend>
          {(
            [
              [false, P.forMe],
              [true, P.forRelative],
            ] as const
          ).map(([relative, label]) => (
            <label key={label} className="flex min-h-11 items-center gap-3 text-base text-ink">
              <input
                type="radio"
                name={forWhomName}
                checked={draft.forRelative === relative}
                onChange={() => setDraft((d) => ({ ...d, forRelative: relative }))}
                className="size-5 accent-accent"
              />
              {label}
            </label>
          ))}
        </fieldset>
      ) : null}

      {draft.forRelative ? (
        <>
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-1 text-base font-semibold text-ink">{P.patientTitle}</legend>
            <TextInput
              label={P.family}
              autoComplete="off"
              required
              value={draft.family}
              onChange={(e) => set('family')(e.target.value)}
              error={errors.family}
            />
            <TextInput
              label={P.given}
              autoComplete="off"
              required
              value={draft.given}
              onChange={(e) => set('given')(e.target.value)}
              error={errors.given}
            />
            {birthDate}
          </fieldset>
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-1 text-base font-semibold text-ink">{P.bookerTitle}</legend>
            <TextInput
              label={P.family}
              autoComplete="family-name"
              required
              value={draft.bookerFamily}
              onChange={(e) => set('bookerFamily')(e.target.value)}
              error={errors.bookerFamily}
            />
            <TextInput
              label={P.given}
              autoComplete="given-name"
              required
              value={draft.bookerGiven}
              onChange={(e) => set('bookerGiven')(e.target.value)}
              error={errors.bookerGiven}
            />
            {phone}
          </fieldset>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">{P.identityHint}</p>
          {phone}
          <TextInput
            label={P.family}
            autoComplete="family-name"
            required
            value={draft.family}
            onChange={(e) => set('family')(e.target.value)}
            error={errors.family}
          />
          <TextInput
            label={P.given}
            autoComplete="given-name"
            required
            value={draft.given}
            onChange={(e) => set('given')(e.target.value)}
            error={errors.given}
          />
        </>
      )}

      <details
        open={more}
        onToggle={(e) => setMore(e.currentTarget.open)}
        className="rounded-md bg-fill px-4 py-3"
      >
        <summary className="cursor-pointer text-sm font-medium text-ink">{P.more}</summary>
        <div className="mt-4 flex flex-col gap-4">
          {draft.forRelative ? null : birthDate}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink">{P.gender}</legend>
            {(
              [
                ['female', P.genderFemale],
                ['male', P.genderMale],
                ['unknown', P.genderUnknown],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex min-h-11 items-center gap-3 text-base text-ink">
                <input
                  type="radio"
                  name={genderName}
                  value={value}
                  checked={draft.gender === value}
                  onChange={() => set('gender')(value)}
                  className="size-5 accent-accent"
                />
                {label}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-col gap-1">
            <label htmlFor={reasonId} className="text-sm font-medium text-ink">
              {P.reason}
            </label>
            <textarea
              id={reasonId}
              rows={3}
              maxLength={REASON_MAX}
              value={draft.reason}
              onChange={(e) => set('reason')(e.target.value)}
              aria-invalid={errors.reason ? true : undefined}
              aria-describedby={errors.reason ? reasonErrorId : undefined}
              className="rounded-md border border-edge bg-surface px-3 py-2 text-base text-ink"
            />
            {errors.reason ? (
              <p id={reasonErrorId} className="text-sm text-alert">
                {errors.reason}
              </p>
            ) : null}
          </div>
        </div>
      </details>

      <PrimaryButton type="submit">{P.continue}</PrimaryButton>
    </form>
  )
}
