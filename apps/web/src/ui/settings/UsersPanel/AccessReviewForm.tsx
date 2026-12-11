import { useState, type FormEvent } from 'react'
import type { AccessReviewDecision, FacilityMfaUserSummary } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import { Alert, Button, NativeSelect, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { loadSite, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { deactivateUser } from '@/auth/userManagement'
import { roleLabel } from '@/auth/roleLabel'
import { FacilityHttpError, postEntitlementReview } from '@/api/facility'
import { AccessMarks, hasAccessMarks } from './AccessMarks'

/** Codes that mean this workstation and the server do not list the same accounts yet. */
const OUT_OF_SYNC = new Set(['review.incomplete', 'review.unknown_account'])

/**
 * The periodic access review (ADR 0002): a decision for every active account, keep it or remove
 * its access, recorded only once each has one. A removal is a deactivation, made here first, so
 * that the review never says removed of an account that kept its access. One's own account can only
 * be kept, as it cannot be deactivated from itself.
 */
export function AccessReviewForm({
  rt,
  session,
  users,
  today,
  mfaByUser,
  onDone,
  onCancel,
}: {
  rt: AppRuntime
  session: Session
  users: readonly User[]
  /** The facility's day, against which each account's last day reads. */
  today: string
  /** Each account's second factor, when the server answered; empty offline. */
  mfaByUser: Readonly<Record<string, FacilityMfaUserSummary>>
  onDone: (counts: { kept: number; removed: number }) => void
  onCancel: () => void
}) {
  const [decisions, setDecisions] = useState<Record<string, AccessReviewDecision>>(() => ({
    [session.user.id]: 'keep',
  }))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const remaining = users.filter((u) => !decisions[u.id]).length

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const site = await loadSite(rt.db)
      if (!site) return
      for (const u of users) {
        if (decisions[u.id] !== 'remove') continue
        const res = await deactivateUser(rt, session, u.id)
        if (!res.ok) return setError(fmt(S.settings.entitlementReviewRemoveFailed, { name: u.name }))
      }
      const chosen = users.map((u) => ({ userId: u.id, decision: decisions[u.id] ?? 'keep' }))
      await postEntitlementReview(site.siteId, { decisions: chosen })
      onDone({
        kept: chosen.filter((d) => d.decision === 'keep').length,
        removed: chosen.filter((d) => d.decision === 'remove').length,
      })
    } catch (err) {
      setError(
        err instanceof FacilityHttpError && OUT_OF_SYNC.has(err.code)
          ? S.settings.entitlementReviewOutOfSync
          : S.settings.usersError,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-ink">{S.settings.entitlementReviewTitle}</h3>
      <p className="text-sm text-muted">{S.settings.entitlementReviewHint}</p>
      <Table caption={S.settings.entitlementReviewTitle} captionHidden>
        <thead>
          <tr>
            <th scope="col" className={TH_CLASS}>
              {S.settings.usersName}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.settings.usersRole}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.settings.entitlementReviewKeep} / {S.settings.entitlementReviewRemove}
            </th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const isSelf = u.id === session.user.id
            return (
              <tr key={u.id} className={TR_CLASS}>
                <td className={TD_CLASS}>
                  <span className="break-words text-ink">{u.name}</span>
                  {isSelf ? (
                    <span className="ml-2 text-sm text-muted">({S.settings.usersYou})</span>
                  ) : null}
                  {hasAccessMarks(u, mfaByUser[u.id]) ? (
                    <p className="mt-1 flex flex-wrap gap-1">
                      <AccessMarks user={u} today={today} mfa={mfaByUser[u.id]} />
                    </p>
                  ) : null}
                </td>
                <td className={TD_CLASS}>{roleLabel(u.role)}</td>
                <td className={TD_CLASS}>
                  <NativeSelect
                    aria-label={fmt(S.settings.entitlementReviewDecision, { name: u.name })}
                    value={decisions[u.id] ?? ''}
                    disabled={isSelf}
                    onChange={(e) => {
                      const next = e.target.value as AccessReviewDecision
                      setDecisions((cur) => ({ ...cur, [u.id]: next }))
                    }}
                  >
                    <option value="" disabled>
                      {S.settings.entitlementReviewPending}
                    </option>
                    <option value="keep">{S.settings.entitlementReviewKeep}</option>
                    <option value="remove">{S.settings.entitlementReviewRemove}</option>
                  </NativeSelect>
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
      {remaining > 0 ? (
        <p className="text-sm text-muted" role="status">
          {fmt(S.settings.entitlementReviewRemaining, { n: remaining })}
        </p>
      ) : null}
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPending={busy} isDisabled={busy || remaining > 0}>
          {S.settings.entitlementReviewSave}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
