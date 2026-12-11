import { useId, useState } from 'react'
import type { AccountProfile, BookingIdentity } from '@kenelafia/api-contract'
import { longDate } from './format'
import { EMPTY_IDENTITY, IdentityForm, identityOf, type IdentityDraft } from './IdentityForm'
import { P, fmt } from './strings'
import { PrimaryButton, QuietButton } from './ui'

/** Draft from an account profile; for a relative, holder names/phone are the booker. */
export function draftFromProfile(
  profile: AccountProfile,
  holder: AccountProfile | undefined,
): IdentityDraft {
  const own = profile.relationship === 'self'
  return {
    ...EMPTY_IDENTITY,
    forRelative: !own,
    family: profile.family,
    given: profile.given,
    birthDate: profile.birthDate ?? '',
    gender: profile.gender ?? '',
    phone: (own ? profile.phone : holder?.phone) ?? '',
    bookerFamily: own ? '' : (holder?.family ?? ''),
    bookerGiven: own ? '' : (holder?.given ?? ''),
  }
}

/** Who the visit is for: one of the account's people (their id), `me`, or `other`. */
export type Who = string

const sameDraft = (a: IdentityDraft, b: IdentityDraft) =>
  (Object.keys(a) as (keyof IdentityDraft)[]).every((key) => a[key] === b[key])

/**
 * Identity step when the tab has account people: pick who the visit is for, or fill the form.
 */
export function AccountIdentity({
  profiles,
  initialWho,
  initialDraft,
  onSubmit,
}: {
  profiles: readonly AccountProfile[]
  /** The answer given before, when the patient came back to this step. */
  initialWho: Who | undefined
  initialDraft: IdentityDraft
  onSubmit: (draft: IdentityDraft, identity: BookingIdentity, who: Who, profileId: string | null) => void
}) {
  const holder = profiles.find((p) => p.relationship === 'self')
  const [who, setWho] = useState<Who | undefined>(initialWho ?? holder?.id)
  const profile = profiles.find((p) => p.id === who)
  const profileDraft = profile ? draftFromProfile(profile, holder) : null
  // Resume edit mode if the visitor already changed the prefilled draft.
  const [editing, setEditing] = useState(
    profileDraft !== null && initialWho === who && !sameDraft(profileDraft, initialDraft),
  )
  const name = useId()

  function draftFor(answer: Who): IdentityDraft {
    if (answer === initialWho) return initialDraft
    const known = profiles.find((p) => p.id === answer)
    if (known) return draftFromProfile(known, holder)
    if (answer === 'other') {
      return {
        ...EMPTY_IDENTITY,
        forRelative: holder !== undefined,
        bookerFamily: holder?.family ?? '',
        bookerGiven: holder?.given ?? '',
        phone: holder?.phone ?? '',
      }
    }
    return EMPTY_IDENTITY
  }

  const choose = (answer: Who) => {
    setWho(answer)
    setEditing(false)
  }
  const option = (key: string, label: string) => (
    <label key={key} className="flex min-h-11 items-center gap-3 text-base text-ink">
      <input
        type="radio"
        name={name}
        checked={who === key}
        onChange={() => choose(key)}
        className="size-5 accent-accent"
      />
      {label}
    </label>
  )
  const known = profileDraft ? identityOf(profileDraft) : null

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium text-ink">{P.forWhom}</legend>
        {profiles.map((p) => option(p.id, `${p.given} ${p.family} (${P.relation[p.relationship]})`))}
        {holder ? null : option('me', P.forMe)}
        {option('other', P.someoneElse)}
      </fieldset>

      {profile && profileDraft && known && !editing ? (
        <>
          <div className="flex flex-col gap-1 rounded-md border border-line px-4 py-3">
            <p className="font-medium text-ink">
              {profile.given} {profile.family}
            </p>
            {profile.birthDate ? (
              <p className="text-sm text-muted">
                {fmt(P.personBorn, { date: longDate(profile.birthDate) })}
              </p>
            ) : null}
            <p className="text-sm text-muted">{fmt(P.personTexts, { phone: known.phone })}</p>
            <QuietButton className="-ml-2 self-start" onClick={() => setEditing(true)}>
              {P.personEdit}
            </QuietButton>
          </div>
          <PrimaryButton onClick={() => onSubmit(profileDraft, known, profile.id, profile.id)}>
            {P.continue}
          </PrimaryButton>
        </>
      ) : who ? (
        <IdentityForm
          key={`${who}-${String(editing)}`}
          askForWhom={false}
          initial={draftFor(who)}
          onSubmit={(draft, identity) => onSubmit(draft, identity, who, profile?.id ?? null)}
        />
      ) : null}
    </div>
  )
}
