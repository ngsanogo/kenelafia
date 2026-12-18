import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, CircleCheck } from 'lucide-react'
import { ChromeUtilities } from '@/app/ChromeUtilities'
import type { EcosystemAccount, EcosystemChart, EcosystemMembership } from '@kenelafia/api-contract'
import { Alert, Button, SectionHeading } from '@/ui/common/primitives'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { DoorCard } from '@/ui/screens/doorChrome'
import { S, fmt } from '@/i18n'
import { closeAccount, leaveAccount } from './accountRoute'
import { setPendingEntry, type EntryIntent } from './entryIntent'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'
import { messageFor } from './accountMessages'
import { RecordRequestsSection } from './RecordRequestsSection'
import { AccountAppointmentsSection } from './AccountAppointmentsSection'
import { AccountProfilesSection } from './AccountProfilesSection'
import { DeleteAccountSection } from './DeleteAccountSection'
import { AccountMfaCard } from './AccountMfaCard'
import { AccountAuthForm } from './AccountAuthForm'
import { AccountRecordPanel } from './AccountRecordPanel'
import { AccountAccessRequestsSection } from './AccountAccessRequestsSection'
import { AccountMembershipsSection } from './AccountMembershipsSection'
import { PrivacyNotice } from '@/ui/common/PrivacyNotice'

/** Default hand-off: leave the intent in memory and return to the clinical shell. */
function enterByDefault(intent: EntryIntent): void {
  setPendingEntry(intent)
  closeAccount()
}

/**
 * Person account on `/patient` (staff: `/pro/compte`): appointments, people, record, grants; staff
 * also see memberships to enter from here. Record replaces the account view (answered where the
 * person is looking).
 */
export function AccountScreen({
  client,
  onClose,
  onEnter,
}: {
  client: EcosystemClient
  onClose?: () => void
  onEnter?: (intent: EntryIntent) => void
}) {
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [account, setAccount] = useState<EcosystemAccount | null>(null)
  const [chart, setChart] = useState<EcosystemChart | null>(null)
  /** Password from this screen only — skip re-ask when entering a facility right after sign-in. */
  const [provenPassword, setProvenPassword] = useState<string | null>(null)

  // View swap removes the pressed control — move focus to the new page title.
  const titleRef = useRef<HTMLHeadingElement>(null)
  const recordOpen = chart !== null
  const viewSwapped = useRef(false)
  useEffect(() => {
    if (!viewSwapped.current) {
      viewSwapped.current = true
      return
    }
    titleRef.current?.focus()
  }, [recordOpen])

  useEffect(() => {
    if (!client.hasSession()) return
    let cancelled = false
    void client
      .account()
      .then((body) => {
        if (!cancelled) setAccount(body)
      })
      .catch(() => {
        if (!cancelled) client.logout()
      })
    return () => {
      cancelled = true
    }
  }, [client])

  async function run(task: () => Promise<void>): Promise<void> {
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      await task()
    } catch (err) {
      setError(err instanceof EcosystemRequestError ? messageFor(err.code) : S.ecosystem.offline)
    } finally {
      setBusy(false)
    }
  }

  const openRecord = () =>
    run(async () => {
      const body = await client.chart()
      setChart(body)
    })

  function enter(membership: EcosystemMembership, withPassword: string): void {
    if (!account) return
    ;(onEnter ?? enterByDefault)({
      siteId: membership.siteId,
      siteName: membership.siteName,
      accountLogin: account.person.login,
      password: withPassword,
    })
  }

  const confirmWorkplace = (place: EcosystemMembership, withPassword: string) =>
    run(async () => {
      await client.confirmWorkplace(place.siteId, withPassword)
      setAccount(await client.account())
      setNotice(fmt(S.ecosystem.invitationConfirmed, { site: place.siteName }))
    })

  async function leaveWorkplace(place: EcosystemMembership, confirmed: boolean): Promise<void> {
    if (
      confirmed &&
      !(await confirm({
        message: fmt(S.ecosystem.leaveSiteConfirm, { site: place.siteName }),
        confirmLabel: S.ecosystem.leaveSite,
        danger: true,
      }))
    )
      return
    await run(async () => {
      await client.leaveWorkplace(place.siteId)
      setAccount(await client.account())
    })
  }

  function signOut(): void {
    client.logout()
    setAccount(null)
    setChart(null)
    setProvenPassword(null)
  }

  function onAuthenticated(home: EcosystemAccount, password: string): void {
    setAccount(home)
    setChart(null)
    setProvenPassword(password)
  }

  // Ordinary exit → public home; facility entry still uses `closeAccount`.
  const close = onClose ?? leaveAccount

  const feedback = (
    <>
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" icon={<CircleCheck size={16} aria-hidden />}>
          {notice}
        </Alert>
      ) : null}
    </>
  )

  return (
    // The door's paper, then the page the rest of the app stands on: a filled button shows on it.
    <div className={`min-h-dvh text-base text-ink ${account ? 'bg-page' : 'bg-fill'}`}>
      <main className="mx-auto flex w-full max-w-lg flex-col gap-8 px-4 py-8 sm:py-12">
        <div className="flex items-center justify-between gap-3">
          <a
            href="/"
            className="inline-flex items-center gap-2 self-start text-base font-semibold text-accent no-underline transition-colors hover:text-accent-hover"
            aria-label={S.topBar.publicHomeAria}
          >
            <img src="/favicon.svg" alt="" width={28} height={28} className="size-7" />
            {S.app.name}
          </a>
          <ChromeUtilities
            languageMenu={S.topBar.languageMenu}
            appearance={{
              menu: S.appearance.title,
              light: S.appearance.light,
              dark: S.appearance.dark,
              system: S.appearance.system,
            }}
          />
        </div>
        <div className="flex flex-col gap-2">
          {chart ? (
            <Button variant="quiet" className="-ml-4 self-start" onPress={() => setChart(null)}>
              <ArrowLeft size={16} aria-hidden />
              {S.ecosystem.back}
            </Button>
          ) : null}
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h1 ref={titleRef} tabIndex={-1} className="text-xl font-semibold break-words">
                {chart ? S.ecosystem.myRecord : S.ecosystem.title}
              </h1>
              <p className="mt-1 break-words text-muted">
                {chart
                  ? S.ecosystem.recordIntro
                  : account
                    ? account.person.displayName
                    : S.ecosystem.intro}
              </p>
            </div>
            {account ? (
              <Button variant="quiet" className="-mr-4 shrink-0" onPress={signOut}>
                {S.ecosystem.logout}
              </Button>
            ) : null}
          </header>
        </div>

        {!account ? (
          <DoorCard>
            <AccountAuthForm
              client={client}
              busy={busy}
              feedback={feedback}
              run={run}
              onWeakPassword={() => setError(S.ecosystem.weakPassword)}
              onAuthenticated={onAuthenticated}
            />
          </DoorCard>
        ) : chart ? (
          <AccountRecordPanel
            chart={chart}
            busy={busy}
            feedback={feedback}
            client={client}
            run={run}
            onChartChange={setChart}
            onAccountChange={setAccount}
          />
        ) : (
          <>
            {feedback}
            {/* What a patient comes for first: their appointments, and the people they book for. */}
            <AccountAppointmentsSection client={client} />
            <AccountProfilesSection client={client} />
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                void openRecord()
              }}
            >
              <SectionHeading
                size="lg"
                title={S.ecosystem.myRecord}
                description={S.ecosystem.recordIntro}
              />
              <Button type="submit" variant="primary" size="lg" isDisabled={busy}>
                {S.ecosystem.openRecord}
              </Button>
            </form>

            <AccountAccessRequestsSection
              accessRequests={account.accessRequests}
              records={account.records}
              chart={chart}
              busy={busy}
              client={client}
              run={run}
              onAccountChange={setAccount}
              onChartChange={setChart}
            />

            <AccountMembershipsSection
              memberships={account.memberships}
              invitations={account.invitations ?? []}
              busy={busy}
              provenPassword={provenPassword}
              onEnter={enter}
              onConfirm={(place, password) => void confirmWorkplace(place, password)}
              onLeave={(place, confirmed) => void leaveWorkplace(place, confirmed)}
            />

            <RecordRequestsSection client={client} records={account.records} />
            <AccountMfaCard client={client} />
            <DeleteAccountSection
              client={client}
              onDeleted={() => {
                setAccount(null)
                setChart(null)
                setProvenPassword(null)
                setError(null)
                setNotice(S.ecosystem.deleteAccountDone)
              }}
            />
          </>
        )}

        <footer className="flex flex-col items-start gap-4">
          <PrivacyNotice
            controller={(() => {
              const names = [
                ...(account?.memberships.map((m) => m.siteName) ?? []),
                ...(chart?.establishments.map((e) => e.siteName) ?? []),
              ].filter((n, i, all) => n.trim() !== '' && all.indexOf(n) === i)
              return names.length > 0 ? { name: names.join(' · ') } : undefined
            })()}
          />
          <Button variant="quiet" className="-ml-4" onPress={close} aria-label={S.topBar.publicHomeAria}>
            {S.topBar.publicHome}
          </Button>
        </footer>
      </main>
    </div>
  )
}
