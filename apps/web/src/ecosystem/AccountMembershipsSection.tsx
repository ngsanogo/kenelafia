import { useState } from 'react'
import type { EcosystemMembership } from '@kenelafia/api-contract'
import { Button, Field, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { roleLabel } from '@/auth/roleLabel'
import type { User } from '@kenelafia/domain/entities'

/** Staff memberships: enter a facility from the account door, with password when needed. */
export function AccountMembershipsSection({
  memberships,
  busy,
  provenPassword,
  onEnter,
}: {
  memberships: EcosystemMembership[]
  busy: boolean
  provenPassword: string | null
  onEnter: (membership: EcosystemMembership, password: string) => void
}) {
  const [enterTarget, setEnterTarget] = useState<EcosystemMembership | null>(null)
  const [enterPassword, setEnterPassword] = useState('')

  function requestEntry(membership: EcosystemMembership): void {
    if (provenPassword) onEnter(membership, provenPassword)
    else {
      setEnterTarget(membership)
      setEnterPassword('')
    }
  }

  if (memberships.length === 0) return null

  return (
    <section className="flex flex-col gap-4">
      <SectionHeading size="lg" title={S.ecosystem.organizations} description={S.ecosystem.orgHint} />
      <ul className="flex flex-col gap-4">
        {memberships.map((membership) => (
          <li key={membership.siteId} className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="min-w-0">
                <p className="font-medium break-words">{membership.siteName}</p>
                <p className="text-sm text-muted">{roleLabel(membership.role as User['role'])}</p>
              </div>
              <Button
                isDisabled={busy}
                onPress={() => requestEntry(membership)}
                aria-label={fmt(S.ecosystem.enterSiteNamed, { site: membership.siteName })}
              >
                {S.ecosystem.enterSite}
              </Button>
            </div>
            {enterTarget?.siteId === membership.siteId ? (
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (enterPassword) onEnter(enterTarget, enterPassword)
                }}
              >
                <p>{fmt(S.ecosystem.enterConfirm, { site: enterTarget.siteName })}</p>
                <Field
                  label={S.ecosystem.password}
                  type="password"
                  value={enterPassword}
                  onChange={setEnterPassword}
                  autoComplete="current-password"
                  autoFocus
                  isRequired
                />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" isDisabled={!enterPassword}>
                    {S.ecosystem.enterSite}
                  </Button>
                  <Button type="button" variant="quiet" onPress={() => setEnterTarget(null)}>
                    {S.ecosystem.back}
                  </Button>
                </div>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
