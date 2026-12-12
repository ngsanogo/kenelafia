import { useCallback, useMemo, useState, type FormEvent } from 'react'
import { Alert, Button, Field, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import { can, canGrant, type Permission } from '@kenelafia/api-contract'
import {
  OVERRIDABLE_PERMISSIONS,
  policyArraysFromModes,
  policyModesFromArrays,
  type PolicyOverrideMode,
} from '@kenelafia/domain/userPolicyAdmin'
import { permissionLabel } from '@/auth/userPolicyLabels'
import { loadUserPolicy, upsertUserPolicy } from '@/auth/userPolicy'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { UserPolicyHistory } from './UserPolicyHistory'
import { UserEffectiveRights } from './UserEffectiveRights'

/** Per-user permission overrides; the target session picks up changes via hot reload. */
export function UserPolicyForm({
  rt,
  session,
  target,
  onDone,
  onCancel,
  onTargetSessionRefresh,
}: {
  rt: AppRuntime
  session: Session
  target: User
  onDone: (name: string) => void
  onCancel: () => void
  /** Called after save when the edited user is the signed-in user (immediate policy reload). */
  onTargetSessionRefresh?: () => void | Promise<void>
}) {
  const [modes, setModes] = useState<Partial<Record<Permission, PolicyOverrideMode>>>({})
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { grant, revoke } = useMemo(() => policyArraysFromModes(modes), [modes])

  const loadPolicy = useCallback(async () => {
    const p = await loadUserPolicy(rt, target.id)
    if (p) {
      setModes(policyModesFromArrays(target.role, p.grant, p.revoke))
      setReason(p.reason ?? '')
    }
  }, [rt, target.id, target.role])

  useLoadEffect(loadPolicy)

  function setMode(perm: Permission, mode: PolicyOverrideMode) {
    setModes((prev) => {
      const next = { ...prev }
      if (mode === 'default') delete next[perm]
      else next[perm] = mode
      return next
    })
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const { grant, revoke } = policyArraysFromModes(modes)
    if ((grant.length > 0 || revoke.length > 0) && !reason.trim()) {
      setError(S.settings.policyReasonRequired)
      return
    }
    setBusy(true)
    try {
      await upsertUserPolicy(rt, session, {
        userId: target.id,
        grant,
        revoke,
        reason: reason.trim() || undefined,
        managedBy: session.user.id,
      })
      if (target.id === session.user.id) await onTargetSessionRefresh?.()
      onDone(target.name)
    } catch {
      setError(S.settings.usersError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-6">
      <div>
        <h3 className="text-sm font-semibold text-ink">
          {fmt(S.settings.policyFor, { name: target.name })}
        </h3>
        <p className="mt-1 text-sm text-muted">{S.settings.policyHint}</p>
      </div>

      <UserPolicyHistory rt={rt} userId={target.id} />

      <div className="flex flex-col gap-2">
        <Table caption={fmt(S.settings.policyFor, { name: target.name })} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.settings.policyColPermission}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.settings.policyColRoleDefault}
              </th>
              <th scope="col" className={`${TH_CLASS} text-center`}>
                {S.settings.policyColDefault}
              </th>
              <th scope="col" className={`${TH_CLASS} text-center`}>
                {S.settings.policyColGrant}
              </th>
              <th scope="col" className={`${TH_CLASS} text-center`}>
                {S.settings.policyColRevoke}
              </th>
            </tr>
          </thead>
          <tbody>
            {OVERRIDABLE_PERMISSIONS.map((perm) => {
              const mode = modes[perm] ?? 'default'
              const roleHas = can(target.role, perm)
              return (
                <tr key={perm} className={TR_CLASS}>
                  <td className={`${TD_CLASS} text-ink`}>{permissionLabel(perm)}</td>
                  <td className={`${TD_CLASS} text-muted`}>
                    {roleHas ? S.settings.policyDefaultYes : S.settings.policyDefaultNo}
                  </td>
                  <td className={`${TD_CLASS} text-center`}>
                    <input
                      type="radio"
                      name={`policy-${perm}`}
                      checked={mode === 'default'}
                      onChange={() => setMode(perm, 'default')}
                      aria-label={`${S.settings.policyColDefault} — ${permissionLabel(perm)}`}
                      className="size-4 accent-ink"
                    />
                  </td>
                  <td className={`${TD_CLASS} text-center`}>
                    <input
                      type="radio"
                      name={`policy-${perm}`}
                      checked={mode === 'grant'}
                      disabled={!canGrant(target.role, perm)}
                      onChange={() => setMode(perm, 'grant')}
                      aria-label={`${S.settings.policyColGrant} — ${permissionLabel(perm)}`}
                      className="size-4 accent-ink disabled:opacity-30"
                    />
                  </td>
                  <td className={`${TD_CLASS} text-center`}>
                    <input
                      type="radio"
                      name={`policy-${perm}`}
                      checked={mode === 'revoke'}
                      onChange={() => setMode(perm, 'revoke')}
                      aria-label={`${S.settings.policyColRevoke} — ${permissionLabel(perm)}`}
                      className="size-4 accent-ink"
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
        <p className="text-sm text-muted">{S.settings.policyDefaultHint}</p>
      </div>

      <UserEffectiveRights role={target.role} grant={grant} revoke={revoke} />

      <Field label={S.settings.policyReason} value={reason} onChange={setReason} autoComplete="off" />

      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPending={busy} isDisabled={busy}>
          {S.settings.policySave}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
