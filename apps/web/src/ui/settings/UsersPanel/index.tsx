import { Fragment, useCallback, useState } from 'react'
import { useLoadEffect } from '../../common/useLoadEffect'
import { AlertTriangle, Download, RotateCcw, ShieldOff, UserPlus } from 'lucide-react'
import {
  Alert,
  Badge,
  Button,
  Card,
  NativeSelect,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { loadSite, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { listActiveUsers, listInactiveUsers, sessionCan, userNeedsPasswordSetup } from '@/auth/session'
import { changeUserRole, deactivateUser } from '@/auth/userManagement'
import { loadSyncToken } from '@/sync/config'
import {
  FacilityHttpError,
  downloadEntitlementReview,
  fetchEntitlementReview,
  listFacilityMfaUsers,
  patchFacilityUserMfa,
  reopenFacilityUser,
  resetFacilityUserMfa,
} from '@/api/facility'
import type { FacilityMfaUserSummary, MfaMode } from '@kenelafia/api-contract'
import { entitlementReviewOverdue } from '@kenelafia/domain/entitlementReview'
import { downloadBlob } from '@/ui/common/download'
import { runWithStepUp, useStepUp } from '@/ui/account/StepUpDialog'
import { UserPolicyForm } from '@/ui/settings/UserPolicyForm'
import { activeUserPolicyIds } from '@/auth/userPolicy'
import { roleLabel } from '@/auth/roleLabel'
import { can } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import { AddUserForm } from './AddUserForm'
import { ResetPasswordForm } from './ResetPasswordForm'
import { ReactivateUserForm } from './ReactivateUserForm'
import { RoleSelect } from './RoleSelect'
import { ConfirmRow } from './ConfirmRow'
import { AccessEndForm } from './AccessEndForm'
import { ProfessionalNumberForm } from './ProfessionalNumberForm'
import { AccessReviewForm } from './AccessReviewForm'
import { AccessMarks, hasAccessMarks } from './AccessMarks'
import { facilityToday } from '@/auth/accessEnd'

export function UsersPanel({
  rt,
  session,
  onSessionPolicyRefresh,
  onPolicySaved,
  onAccountsRead,
}: {
  rt: AppRuntime
  session: Session
  onSessionPolicyRefresh?: () => void | Promise<void>
  onPolicySaved?: () => void
  /** The list was read again: after a change made here, whoever else lists the accounts follows. */
  onAccountsRead?: () => void
}) {
  const canAdminUsers = sessionCan(session, 'admin:users') || sessionCan(session, 'user:manage')
  const canAdminAccess = sessionCan(session, 'admin:access') || sessionCan(session, 'user:manage')
  // Mirrors the server's gates on `/facility/mfa/users*` and on a `User`'s last day (`user:manage`):
  // offering those controls to `admin:users` alone would show changes the server refuses.
  const canManageAccounts = sessionCan(session, 'user:manage')
  const askStepUp = useStepUp()
  const [users, setUsers] = useState<User[] | null>(null)
  const [policyUserIds, setPolicyUserIds] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<
    | 'list'
    | 'add'
    | 'review'
    | { kind: 'reset'; user: User }
    | { kind: 'policy'; user: User }
    | { kind: 'reactivate'; user: User }
    | { kind: 'accessEnd'; user: User }
    | { kind: 'number'; user: User }
  >('list')
  const [inactive, setInactive] = useState<User[]>([])
  const [mfaByUser, setMfaByUser] = useState<Record<string, FacilityMfaUserSummary>>({})
  // A facility mandate overrides every personal exemption: the panel must not offer one.
  const [mfaMandatory, setMfaMandatory] = useState(false)
  const [confirmMfaReset, setConfirmMfaReset] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmOff, setConfirmOff] = useState<string | null>(null)
  const [confirmRole, setConfirmRole] = useState<{ userId: string; role: User['role'] } | null>(null)
  const [lastEntitlementReviewAt, setLastEntitlementReviewAt] = useState<string | null>(null)
  const [entitlementBusy, setEntitlementBusy] = useState(false)
  // The facility's day, for each account's last day: on the facility's zone once the site is read.
  const [today, setToday] = useState(() => facilityToday(null))

  const reload = useCallback(async () => {
    const [list, policyIds, deleted, site] = await Promise.all([
      listActiveUsers(rt),
      activeUserPolicyIds(rt),
      canAdminUsers ? listInactiveUsers(rt) : Promise.resolve([]),
      loadSite(rt.db),
    ])
    setUsers(list)
    setPolicyUserIds(policyIds)
    setInactive(deleted)
    setToday(facilityToday(site))
    onAccountsRead?.()
    if (site && loadSyncToken(site.siteId) && canManageAccounts) {
      // Offline or refused: the MFA controls simply do not show — the rest of the panel is local.
      const mfa = await listFacilityMfaUsers(site.siteId).catch(() => null)
      if (mfa) {
        const map: Record<string, FacilityMfaUserSummary> = {}
        for (const row of mfa.users) map[row.userId] = row
        setMfaByUser(map)
        setMfaMandatory(mfa.siteMandatory)
      }
    }
    if (site && loadSyncToken(site.siteId) && canAdminUsers) {
      const review = await fetchEntitlementReview(site.siteId).catch(() => null)
      setLastEntitlementReviewAt(review?.latest?.reviewedAt ?? null)
    }
  }, [rt, canAdminUsers, canManageAccounts, onAccountsRead])

  function stepUpForSite(siteId: string) {
    const username = session.user.username?.trim()
    if (!username) throw new FacilityHttpError(401, 'auth.step_up_required')
    return { siteId, username }
  }

  async function downloadReview(format: 'csv' | 'json') {
    setNotice(null)
    setEntitlementBusy(true)
    try {
      const site = await loadSite(rt.db)
      if (!site) return
      const blob = await runWithStepUp(
        askStepUp,
        () => stepUpForSite(site.siteId),
        () => downloadEntitlementReview(site.siteId, format),
      )
      downloadBlob(blob, `entitlement-review.${format}`)
    } catch (err) {
      setNotice(
        err instanceof FacilityHttpError
          ? ((S.mfa.errors as Record<string, string>)[err.code] ?? S.mfa.errors.request_failed)
          : S.mfa.errors.request_failed,
      )
    } finally {
      setEntitlementBusy(false)
    }
  }

  function mfaError(err: unknown): string {
    const map = S.mfa.errors as Record<string, string>
    return err instanceof FacilityHttpError
      ? (map[err.code] ?? S.mfa.errors.request_failed)
      : S.mfa.errors.request_failed
  }

  async function setMfaMode(u: User, mode: MfaMode) {
    setNotice(null)
    try {
      const site = await loadSite(rt.db)
      if (!site) return
      // Sensitive: lowering or raising MFA must re-prove the administrator (server also requires it).
      await runWithStepUp(
        askStepUp,
        () => stepUpForSite(site.siteId),
        () => patchFacilityUserMfa(site.siteId, u.id, mode),
      )
      setMfaByUser((cur) => {
        const row = cur[u.id]
        return row ? { ...cur, [u.id]: { ...row, mfaMode: mode } } : cur
      })
      setNotice(fmt(S.settings.mfaSaved, { name: u.name }))
    } catch (err) {
      setNotice(mfaError(err))
    }
  }

  async function reopenAccess(u: User) {
    setNotice(null)
    try {
      const site = await loadSite(rt.db)
      if (!site) return
      await runWithStepUp(
        askStepUp,
        () => stepUpForSite(site.siteId),
        () => reopenFacilityUser(site.siteId, u.id),
      )
      setMfaByUser((cur) => {
        const row = cur[u.id]
        return row ? { ...cur, [u.id]: { ...row, idle: false } } : cur
      })
      setNotice(fmt(S.settings.usersReopened, { name: u.name }))
    } catch (err) {
      setNotice(mfaError(err))
    }
  }

  async function resetMfa(u: User) {
    setNotice(null)
    setConfirmMfaReset(null)
    try {
      const site = await loadSite(rt.db)
      if (!site) return
      await runWithStepUp(
        askStepUp,
        () => stepUpForSite(site.siteId),
        () => resetFacilityUserMfa(site.siteId, u.id),
      )
      setMfaByUser((cur) => {
        const row = cur[u.id]
        return row ? { ...cur, [u.id]: { ...row, totpEnrolled: false, passkeyEnrolled: false } } : cur
      })
      setNotice(fmt(S.settings.mfaResetDone, { name: u.name }))
    } catch (err) {
      setNotice(mfaError(err))
    }
  }
  useLoadEffect(reload)

  if (!canAdminUsers && !canAdminAccess) return null

  const showMfa = canManageAccounts && Object.keys(mfaByUser).length > 0
  const columns = 3

  return (
    <Card title={S.settings.usersTitle} description={S.settings.usersHint}>
      <div className="flex flex-col gap-6">
        {canAdminUsers ? (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-ink">{S.settings.entitlementReviewTitle}</h3>
            <p className="text-sm text-muted">{S.settings.entitlementReviewHint}</p>
            <p className="text-sm text-ink">
              {lastEntitlementReviewAt
                ? fmt(S.settings.entitlementReviewLastAt, {
                    date: formatRecordedDateTime(lastEntitlementReviewAt),
                  })
                : S.settings.entitlementReviewNever}
            </p>
            {entitlementReviewOverdue(lastEntitlementReviewAt) ? (
              <p className="flex items-start gap-1 text-sm font-medium text-alert" role="status">
                <span className="flex h-5 shrink-0 items-center">
                  <AlertTriangle size={16} aria-hidden />
                </span>
                {S.settings.entitlementReviewOverdue}
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                isDisabled={entitlementBusy || mode !== 'list'}
                onPress={() => {
                  setNotice(null)
                  setMode('review')
                }}
              >
                {S.settings.entitlementReviewStart}
              </Button>
              <Button
                variant="quiet"
                isDisabled={entitlementBusy}
                onPress={() => void downloadReview('csv')}
              >
                <Download size={16} aria-hidden />
                {S.settings.entitlementReviewDownloadCsv}
              </Button>
              <Button
                variant="quiet"
                isDisabled={entitlementBusy}
                onPress={() => void downloadReview('json')}
              >
                <Download size={16} aria-hidden />
                {S.settings.entitlementReviewDownloadJson}
              </Button>
            </div>
          </section>
        ) : null}

        <Table caption={S.settings.usersTitle} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.settings.usersName}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.settings.usersRole}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.settings.usersActions}
              </th>
            </tr>
          </thead>
          <tbody>
            {(users ?? []).map((u) => {
              const isSelf = u.id === session.user.id
              const mfa = mfaByUser[u.id]
              const marks =
                hasAccessMarks(u, mfa) || policyUserIds.has(u.id) || userNeedsPasswordSetup(u)
              return (
                <Fragment key={u.id}>
                  <tr className={TR_CLASS}>
                    <td className={TD_CLASS}>
                      <p className="text-base font-semibold break-words text-ink">
                        {u.name}{' '}
                        {isSelf ? (
                          <span className="text-sm font-normal text-muted">({S.settings.usersYou})</span>
                        ) : null}
                      </p>
                      <p className="text-sm text-muted">@{u.username}</p>
                      {u.professionalNumber ? (
                        <p className="text-sm text-muted">
                          {fmt(S.documents.professionalNumber, { number: u.professionalNumber })}
                        </p>
                      ) : null}
                      {marks ? (
                        <p className="mt-1 flex flex-wrap gap-1">
                          <AccessMarks user={u} today={today} mfa={mfa} />
                          {policyUserIds.has(u.id) ? (
                            <Badge tone="primary">{S.settings.policyActiveBadge}</Badge>
                          ) : null}
                          {userNeedsPasswordSetup(u) ? (
                            <Badge tone="warn">{S.settings.usersPendingPassword}</Badge>
                          ) : null}
                        </p>
                      ) : null}
                    </td>
                    {/* One above the other: side by side they leave no room for the actions at
                        1280 px, and how wide the words are depends on the computer's font. */}
                    <td className={`${TD_CLASS} space-y-3`}>
                      {!isSelf && canAdminAccess ? (
                        <RoleSelect
                          value={u.role}
                          label={`${S.settings.usersRole} — ${u.name}`}
                          onChange={(next) => {
                            setNotice(null)
                            if (
                              next !== u.role &&
                              can(next, 'admin:users') &&
                              !can(u.role, 'admin:users')
                            ) {
                              setConfirmRole({ userId: u.id, role: next })
                              return
                            }
                            setConfirmRole(null)
                            void setRole(u, next)
                          }}
                        />
                      ) : (
                        <span className="text-ink">{roleLabel(u.role)}</span>
                      )}
                      {showMfa && !isSelf && mfa ? (
                        <div className="flex flex-col items-start gap-1">
                          <NativeSelect
                            compact
                            label={S.mfa.profileTitle}
                            aria-label={fmt(S.settings.mfaMode, { name: u.name })}
                            description={
                              mfaMandatory && mfa.mfaMode === 'off'
                                ? S.settings.mfaMandatoryHint
                                : undefined
                            }
                            value={mfa.mfaMode}
                            onChange={(e) => void setMfaMode(u, e.target.value as MfaMode)}
                          >
                            <option value="inherit">{S.settings.mfaInherit}</option>
                            <option value="required">{S.settings.mfaRequired}</option>
                            {/* Under a mandate an exemption does nothing: not offered, and one
                                recorded before the mandate says so. */}
                            {!mfaMandatory ? (
                              <option value="off">{S.settings.mfaOff}</option>
                            ) : mfa.mfaMode === 'off' ? (
                              <option value="off">{S.settings.mfaOffWhileMandatory}</option>
                            ) : null}
                          </NativeSelect>
                          {mfa.totpEnrolled || mfa.passkeyEnrolled ? (
                            <Button
                              variant="quiet"
                              onPress={() => {
                                setNotice(null)
                                setConfirmMfaReset(u.id)
                              }}
                            >
                              <ShieldOff size={16} aria-hidden />
                              {S.settings.mfaReset}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    <td className={TD_CLASS}>
                      {/* The words in a row; each name says whose account it acts on, and
                          contains the visible word (WCAG 2.5.3). */}
                      <div className="-ml-4 flex flex-wrap">
                        {!isSelf ? (
                          <>
                            {mfa?.idle ? (
                              <Button
                                variant="quiet"
                                aria-label={`${S.settings.usersReopen} — ${u.name}`}
                                className="shrink-0"
                                onPress={() => void reopenAccess(u)}
                              >
                                {S.settings.usersReopen}
                              </Button>
                            ) : null}
                            {canAdminAccess ? (
                              <Button
                                variant="quiet"
                                aria-label={`${S.settings.policyEdit} — ${u.name}`}
                                className="shrink-0"
                                onPress={() => {
                                  setNotice(null)
                                  setMode({ kind: 'policy', user: u })
                                }}
                              >
                                {S.settings.policyEdit}
                              </Button>
                            ) : null}
                            <Button
                              variant="quiet"
                              aria-label={`${S.settings.usersResetPassword} — ${u.name}`}
                              className="shrink-0"
                              onPress={() => {
                                setNotice(null)
                                setMode({ kind: 'reset', user: u })
                              }}
                              isDisabled={!canAdminUsers}
                            >
                              {S.settings.usersResetPasswordShort}
                            </Button>
                            {canManageAccounts ? (
                              <Button
                                variant="quiet"
                                aria-label={`${S.settings.usersAccessEnd} — ${u.name}`}
                                className="shrink-0"
                                onPress={() => {
                                  setNotice(null)
                                  setMode({ kind: 'accessEnd', user: u })
                                }}
                              >
                                {S.settings.usersAccessEnd}
                              </Button>
                            ) : null}
                            <Button
                              variant="quiet"
                              aria-label={`${S.settings.usersDeactivate} — ${u.name}`}
                              className="shrink-0"
                              onPress={() => {
                                setNotice(null)
                                setConfirmOff(u.id)
                              }}
                              isDisabled={!canAdminUsers}
                            >
                              {S.settings.usersDeactivate}
                            </Button>
                          </>
                        ) : null}
                        {/* Only for who writes care: nothing is printed over a cashier's name. */}
                        {canManageAccounts && can(u.role, 'clinical:write') ? (
                          <Button
                            variant="quiet"
                            aria-label={`${S.settings.usersNumber} — ${u.name}`}
                            className="shrink-0"
                            onPress={() => {
                              setNotice(null)
                              setMode({ kind: 'number', user: u })
                            }}
                          >
                            {S.settings.usersNumber}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>

                  {confirmOff === u.id ? (
                    <ConfirmRow
                      columns={columns}
                      message={fmt(S.settings.usersDeactivateConfirm, { name: u.name })}
                      confirmLabel={S.settings.usersDeactivate}
                      onConfirm={() => {
                        setConfirmOff(null)
                        void doDeactivate(u)
                      }}
                      onCancel={() => setConfirmOff(null)}
                    />
                  ) : null}

                  {confirmMfaReset === u.id ? (
                    <ConfirmRow
                      columns={columns}
                      message={fmt(S.settings.mfaResetConfirm, { name: u.name })}
                      confirmLabel={S.settings.mfaResetApply}
                      onConfirm={() => void resetMfa(u)}
                      onCancel={() => setConfirmMfaReset(null)}
                    />
                  ) : null}

                  {confirmRole?.userId === u.id ? (
                    <ConfirmRow
                      columns={columns}
                      message={fmt(S.settings.usersEscalateConfirm, {
                        name: u.name,
                        role: roleLabel(confirmRole.role),
                      })}
                      confirmLabel={S.settings.usersEscalateApply}
                      onConfirm={() => {
                        const target = confirmRole.role
                        setConfirmRole(null)
                        void setRole(u, target)
                      }}
                      onCancel={() => setConfirmRole(null)}
                    />
                  ) : null}
                </Fragment>
              )
            })}
          </tbody>
        </Table>

        {mode === 'list' && canAdminUsers && inactive.length > 0 ? (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-ink">{S.settings.usersDeactivatedTitle}</h3>
            <Table caption={S.settings.usersDeactivatedTitle} captionHidden>
              <tbody>
                {inactive.map((u) => (
                  <tr key={u.id} className={TR_CLASS}>
                    <td className={`${TD_CLASS} text-muted`}>
                      <span className="break-words">{u.name}</span>
                      <span className="block text-sm">@{u.username}</span>
                    </td>
                    <td className={`${TD_CLASS} text-muted`}>{roleLabel(u.role)}</td>
                    <td className={`${TD_CLASS} text-right`}>
                      <Button
                        variant="quiet"
                        onPress={() => {
                          setNotice(null)
                          setMode({ kind: 'reactivate', user: u })
                        }}
                      >
                        <RotateCcw size={16} aria-hidden />
                        {S.settings.usersReactivate}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </section>
        ) : null}

        {mode === 'list' ? (
          <div>
            <Button
              onPress={() => {
                setNotice(null)
                setMode('add')
              }}
              isDisabled={!canAdminUsers}
            >
              <UserPlus size={16} aria-hidden />
              {S.settings.usersAdd}
            </Button>
          </div>
        ) : mode === 'add' ? (
          <AddUserForm
            rt={rt}
            session={session}
            onDone={(name) => {
              setMode('list')
              setNotice(fmt(S.settings.usersDone, { name }))
              void reload()
            }}
            onCancel={() => setMode('list')}
          />
        ) : mode === 'review' ? (
          <AccessReviewForm
            rt={rt}
            session={session}
            users={users ?? []}
            today={today}
            mfaByUser={mfaByUser}
            onDone={(counts) => {
              setMode('list')
              setNotice(S.settings.entitlementReviewRecorded(counts.kept, counts.removed))
              void reload()
            }}
            onCancel={() => setMode('list')}
          />
        ) : mode.kind === 'reset' ? (
          <ResetPasswordForm
            rt={rt}
            session={session}
            target={mode.user}
            onDone={(name) => {
              setMode('list')
              setNotice(fmt(S.settings.usersResetDone, { name }))
            }}
            onCancel={() => setMode('list')}
          />
        ) : mode.kind === 'policy' ? (
          <UserPolicyForm
            rt={rt}
            session={session}
            target={mode.user}
            onTargetSessionRefresh={onSessionPolicyRefresh}
            onDone={(name) => {
              setMode('list')
              setNotice(fmt(S.settings.policySaved, { name }))
              onPolicySaved?.()
              void reload()
            }}
            onCancel={() => setMode('list')}
          />
        ) : mode.kind === 'accessEnd' ? (
          <AccessEndForm
            rt={rt}
            session={session}
            target={mode.user}
            onDone={(name, day) => {
              setMode('list')
              setNotice(
                day
                  ? fmt(S.settings.usersAccessEndSaved, { name, date: formatRecordedDate(day) })
                  : fmt(S.settings.usersAccessEndCleared, { name }),
              )
              void reload()
            }}
            onCancel={() => setMode('list')}
          />
        ) : mode.kind === 'number' ? (
          <ProfessionalNumberForm
            rt={rt}
            session={session}
            target={mode.user}
            onDone={(name) => {
              setMode('list')
              setNotice(fmt(S.settings.usersNumberSaved, { name }))
              void reload()
            }}
            onCancel={() => setMode('list')}
          />
        ) : mode.kind === 'reactivate' ? (
          <ReactivateUserForm
            rt={rt}
            session={session}
            target={mode.user}
            onDone={(name) => {
              setMode('list')
              setNotice(fmt(S.settings.usersReactivated, { name }))
              void reload()
            }}
            onCancel={() => setMode('list')}
          />
        ) : null}

        {/* At the bottom of the window while the panel is on screen: the act may be on any row of a
            long roster or in a form under it, and a deactivated person's row is gone. Always
            there, so that a screen reader announces the outcome when it appears. */}
        <div role="status" className="sticky bottom-4 z-10">
          {notice ? (
            <Alert tone="info" role="none" className="shadow-overlay">
              {notice}
            </Alert>
          ) : null}
        </div>
      </div>
    </Card>
  )

  async function setRole(u: User, next: User['role']) {
    const res = await changeUserRole(rt, session, u.id, next)
    if (!res.ok) {
      setNotice(
        res.reason === 'last-administrator' ? S.settings.usersLastAdministrator : S.settings.usersError,
      )
      return
    }
    await reload()
  }

  async function doDeactivate(u: User) {
    // Visible re-proof before cutting a colleague: local write still goes through, then sync.
    const site = await loadSite(rt.db)
    if (site && loadSyncToken(site.siteId)) {
      const proved = await askStepUp({
        ...stepUpForSite(site.siteId),
        hint: S.mfa.stepUpHint,
      })
      if (!proved) return
    }
    const res = await deactivateUser(rt, session, u.id)
    if (!res.ok) {
      setNotice(
        res.reason === 'last-administrator' ? S.settings.usersLastAdministrator : S.settings.usersError,
      )
      return
    }
    setNotice(fmt(S.settings.usersDeactivated, { name: u.name }))
    await reload()
  }
}
