import { useState } from 'react'
import type { EcosystemMembership } from '@kenelafia/api-contract'
import { Button, Field, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { roleLabel } from '@/auth/roleLabel'
import type { User } from '@kenelafia/domain/entities'

/**
 * Where the account holder works: the establishments waiting for their word, then the confirmed
 * ones, entered from here. Both acts take the account password, asked when this tab has not just
 * proven it.
 */
export function AccountMembershipsSection({
  memberships,
  invitations,
  busy,
  provenPassword,
  onEnter,
  onConfirm,
  onLeave,
}: {
  memberships: EcosystemMembership[]
  invitations: EcosystemMembership[]
  busy: boolean
  provenPassword: string | null
  onEnter: (membership: EcosystemMembership, password: string) => void
  onConfirm: (membership: EcosystemMembership, password: string) => void
  /** Declines a workplace that waits, or leaves a confirmed one. */
  onLeave: (membership: EcosystemMembership, confirmed: boolean) => void
}) {
  return (
    <>
      {invitations.length > 0 ? (
        <section className="flex flex-col gap-4">
          <SectionHeading
            size="lg"
            title={S.ecosystem.invitationsTitle}
            description={S.ecosystem.invitationsHint}
          />
          <ul className="flex flex-col gap-4">
            {invitations.map((place) => (
              <WorkplaceRow
                key={place.siteId}
                place={place}
                busy={busy}
                provenPassword={provenPassword}
                act={S.ecosystem.invitationConfirm}
                actNamed={S.ecosystem.invitationConfirmNamed}
                prompt={S.ecosystem.invitationPassword}
                onAct={onConfirm}
                leave={S.ecosystem.invitationDecline}
                leaveNamed={S.ecosystem.invitationDeclineNamed}
                onLeave={() => onLeave(place, false)}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {memberships.length > 0 ? (
        <section className="flex flex-col gap-4">
          <SectionHeading
            size="lg"
            title={S.ecosystem.organizations}
            description={S.ecosystem.orgHint}
          />
          <ul className="flex flex-col gap-4">
            {memberships.map((place) => (
              <WorkplaceRow
                key={place.siteId}
                place={place}
                busy={busy}
                provenPassword={provenPassword}
                act={S.ecosystem.enterSite}
                actNamed={S.ecosystem.enterSiteNamed}
                prompt={S.ecosystem.enterConfirm}
                onAct={onEnter}
                leave={S.ecosystem.leaveSite}
                leaveNamed={S.ecosystem.leaveSiteNamed}
                onLeave={() => onLeave(place, true)}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

function WorkplaceRow({
  place,
  busy,
  provenPassword,
  act,
  actNamed,
  prompt,
  onAct,
  leave,
  leaveNamed,
  onLeave,
}: {
  place: EcosystemMembership
  busy: boolean
  provenPassword: string | null
  act: string
  actNamed: string
  prompt: string
  onAct: (place: EcosystemMembership, password: string) => void
  leave: string
  leaveNamed: string
  onLeave: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [password, setPassword] = useState('')
  const named = { site: place.siteName }

  function start(): void {
    if (provenPassword) onAct(place, provenPassword)
    else {
      setPassword('')
      setAsking(true)
    }
  }

  return (
    <li className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-medium break-words">{place.siteName}</p>
          <p className="text-sm text-muted">{roleLabel(place.role as User['role'])}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="quiet"
            isDisabled={busy}
            onPress={onLeave}
            aria-label={fmt(leaveNamed, named)}
          >
            {leave}
          </Button>
          <Button isDisabled={busy} onPress={start} aria-label={fmt(actNamed, named)}>
            {act}
          </Button>
        </div>
      </div>
      {asking ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (password) onAct(place, password)
          }}
        >
          <p>{fmt(prompt, named)}</p>
          <Field
            label={S.ecosystem.password}
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            autoFocus
            isRequired
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" isDisabled={busy || !password}>
              {act}
            </Button>
            <Button type="button" variant="quiet" onPress={() => setAsking(false)}>
              {S.ecosystem.back}
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  )
}
