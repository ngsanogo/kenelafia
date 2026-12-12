import { useCallback, useState, type FormEvent } from 'react'
import {
  ACCOUNT_PROFILES_MAX,
  parseAccountProfile,
  PROFILE_RELATIONSHIPS,
  type AccountProfile,
  type AccountProfileError,
  type AccountProfileInput,
  type BookingGender,
  type ProfileRelationship,
} from '@kenelafia/api-contract'
import { AlertTriangle } from 'lucide-react'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { Alert, Button, DateField, Field, NativeSelect, SectionHeading } from '@/ui/common/primitives'
import { useLoadable } from '@/ui/common/useLoadable'
import { messageFor } from './accountMessages'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

interface Draft {
  relationship: ProfileRelationship
  family: string
  given: string
  birthDate: string
  gender: BookingGender | ''
  phone: string
}

const RELATIVE_RELATIONSHIPS = PROFILE_RELATIONSHIPS.filter((r) => r !== 'self')
const GENDERS: readonly BookingGender[] = ['unknown', 'female', 'male']

function draftOf(profile: AccountProfile | null, relationship: ProfileRelationship): Draft {
  return {
    relationship: profile?.relationship ?? relationship,
    family: profile?.family ?? '',
    given: profile?.given ?? '',
    birthDate: profile?.birthDate ?? '',
    gender: profile?.gender ?? '',
    phone: profile?.phone ?? '',
  }
}

/** The refusals this section says in its own words; anything else, as the account door does. */
function refusalOf(err: unknown): string {
  if (!(err instanceof EcosystemRequestError)) return S.ecosystem.offline
  if (err.code === 'ecosystem.profile_exists') return S.ecosystem.profileExists
  if (err.code === 'ecosystem.profiles_full') return S.ecosystem.profilesFull
  if (err.code === 'ecosystem.profile_not_found') return S.ecosystem.profileGone
  return messageFor(err.code)
}

const nameOf = (p: { given: string; family: string }) => `${p.given} ${p.family}`

/** One person's form: the holder gives a number, a relative a birth date. */
function ProfileForm({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: Draft
  busy: boolean
  onSave: (input: AccountProfileInput) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState<AccountProfileError | null>(null)
  const self = draft.relationship === 'self'
  const set = (field: keyof Draft) => (value: string) => setDraft((d) => ({ ...d, [field]: value }))
  const errorOf = (field: AccountProfileError) =>
    error === field ? S.ecosystem.profileInvalid[field] : undefined

  function submit(event: FormEvent) {
    event.preventDefault()
    const parsed = parseAccountProfile({
      relationship: draft.relationship,
      family: draft.family,
      given: draft.given,
      birthDate: draft.birthDate,
      ...(draft.gender ? { gender: draft.gender } : {}),
      ...(self ? { phone: draft.phone } : {}),
    })
    if (!parsed.ok) {
      setError(parsed.field)
      return
    }
    setError(null)
    onSave(parsed.value)
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-4 rounded-md border border-line px-4 py-4"
    >
      {self ? null : (
        <NativeSelect
          label={S.ecosystem.relationshipLabel}
          isRequired
          value={draft.relationship}
          onChange={(e) => set('relationship')(e.target.value)}
          errorMessage={errorOf('relationship')}
        >
          {RELATIVE_RELATIONSHIPS.map((r) => (
            <option key={r} value={r}>
              {S.ecosystem.relationship[r]}
            </option>
          ))}
        </NativeSelect>
      )}
      <Field
        label={S.ecosystem.profileFamily}
        isRequired
        autoComplete={self ? 'family-name' : 'off'}
        value={draft.family}
        onChange={set('family')}
        errorMessage={errorOf('family')}
      />
      <Field
        label={S.ecosystem.profileGiven}
        isRequired
        autoComplete={self ? 'given-name' : 'off'}
        value={draft.given}
        onChange={set('given')}
        errorMessage={errorOf('given')}
      />
      <DateField
        label={S.ecosystem.profileBirthDate}
        isRequired={!self}
        autoComplete={self ? 'bday' : 'off'}
        value={draft.birthDate}
        onChange={set('birthDate')}
        errorMessage={errorOf('birthDate')}
      />
      <NativeSelect
        label={S.ecosystem.profileGender}
        value={draft.gender || 'unknown'}
        onChange={(e) => set('gender')(e.target.value)}
        errorMessage={errorOf('gender')}
      >
        {GENDERS.map((g) => (
          <option key={g} value={g}>
            {S.ecosystem.profileGenderOption[g]}
          </option>
        ))}
      </NativeSelect>
      {self ? (
        <Field
          label={S.ecosystem.profilePhone}
          description={S.ecosystem.profilePhoneHint}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          isRequired
          value={draft.phone}
          onChange={set('phone')}
          errorMessage={errorOf('phone')}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" isDisabled={busy}>
          {S.ecosystem.profileSave}
        </Button>
        <Button variant="quiet" isDisabled={busy} onPress={onCancel}>
          {S.ecosystem.profileCancel}
        </Button>
      </div>
    </form>
  )
}

/**
 * People the account books for (holder + relatives). Booking details only — no chart from here.
 */
export function AccountProfilesSection({ client }: { client: EcosystemClient }) {
  const confirm = useConfirm()
  const load = useCallback(() => client.profiles(), [client])
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.ecosystem.profilesError })
  /** The form on show: a person being edited, or a new one of this relation. */
  const [editing, setEditing] = useState<{
    profile: AccountProfile | null
    relationship: ProfileRelationship
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const people = data ?? []
  const hasHolder = people.some((p) => p.relationship === 'self')
  const full = people.length >= ACCOUNT_PROFILES_MAX

  async function act(work: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await work()
      setEditing(null)
    } catch (err) {
      setError(refusalOf(err))
    } finally {
      setBusy(false)
      await reload()
    }
  }

  async function remove(profile: AccountProfile) {
    const ok = await confirm({
      title: S.ecosystem.profileRemoveTitle,
      message: fmt(S.ecosystem.profileRemoveConfirm, { name: nameOf(profile) }),
      confirmLabel: S.ecosystem.profileRemove,
      danger: true,
    })
    if (ok) await act(() => client.removeProfile(profile.id))
  }

  const form = (profile: AccountProfile | null, relationship: ProfileRelationship) => (
    <ProfileForm
      initial={draftOf(profile, relationship)}
      busy={busy}
      onCancel={() => setEditing(null)}
      onSave={(input) =>
        void act(() => (profile ? client.updateProfile(profile.id, input) : client.addProfile(input)))
      }
    />
  )

  return (
    <section aria-label={S.ecosystem.profilesTitle} className="flex flex-col gap-4">
      <SectionHeading
        size="lg"
        title={S.ecosystem.profilesTitle}
        description={S.ecosystem.profilesHint}
      />
      {loadError ? <p className="text-alert">{loadError}</p> : null}
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      {data && people.length === 0 ? <p className="text-muted">{S.ecosystem.profilesEmpty}</p> : null}
      <ul className="flex flex-col gap-3">
        {people.map((profile) =>
          editing?.profile?.id === profile.id ? (
            <li key={profile.id}>{form(profile, profile.relationship)}</li>
          ) : (
            <li key={profile.id} className="flex flex-col gap-2 rounded-md border border-line px-4 py-3">
              <p className="font-medium text-ink">{nameOf(profile)}</p>
              <p className="text-sm text-muted">
                {[
                  S.ecosystem.relationship[profile.relationship],
                  profile.birthDate ? formatRecordedDate(profile.birthDate) : null,
                  profile.phone ?? null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="quiet"
                  isDisabled={busy}
                  aria-label={fmt(S.ecosystem.profileEditNamed, { name: nameOf(profile) })}
                  onPress={() => setEditing({ profile, relationship: profile.relationship })}
                >
                  {S.ecosystem.profileEdit}
                </Button>
                <Button
                  variant="quiet"
                  isDisabled={busy}
                  aria-label={fmt(S.ecosystem.profileRemoveNamed, { name: nameOf(profile) })}
                  onPress={() => void remove(profile)}
                >
                  <span className="text-alert">{S.ecosystem.profileRemove}</span>
                </Button>
              </div>
            </li>
          ),
        )}
      </ul>
      {editing && editing.profile === null ? form(null, editing.relationship) : null}
      {data && !editing ? (
        <div className="flex flex-wrap gap-2">
          {hasHolder ? null : (
            <Button
              isDisabled={busy || full}
              onPress={() => setEditing({ profile: null, relationship: 'self' })}
            >
              {S.ecosystem.profileAddSelf}
            </Button>
          )}
          <Button
            isDisabled={busy || full}
            onPress={() => setEditing({ profile: null, relationship: 'child' })}
          >
            {S.ecosystem.profileAdd}
          </Button>
        </div>
      ) : null}
      {full ? <p className="text-sm text-muted">{S.ecosystem.profilesFull}</p> : null}
    </section>
  )
}
