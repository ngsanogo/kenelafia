import { Badge, Table, TD_CLASS, TH_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Role, Permission } from '@kenelafia/api-contract'
import { effectiveRightsRows } from '@kenelafia/domain/userPolicyAdmin'
import { permissionLabel } from '@/auth/userPolicyLabels'

/** Live preview of effective rights (role + current grant/revoke selections). */
export function UserEffectiveRights({
  role,
  grant,
  revoke,
}: {
  role: Role
  grant: readonly Permission[]
  revoke: readonly Permission[]
}) {
  const rows = effectiveRightsRows(role, grant, revoke)
  const changed = rows.some((r) => r.overridden)

  return (
    <section className="flex flex-col gap-2">
      <div>
        <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
          {S.settings.policyEffectiveTitle}
          {changed ? <Badge tone="warn">{S.settings.policyEffectiveChanged}</Badge> : null}
        </h4>
        <p className="mt-1 text-sm text-muted">{S.settings.policyEffectiveHint}</p>
      </div>
      <Table caption={S.settings.policyEffectiveTitle} captionHidden>
        <thead>
          <tr>
            <th scope="col" className={TH_CLASS}>
              {S.settings.policyColPermission}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.settings.policyColRoleDefault}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.settings.policyEffectiveCol}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            // An override is a well AND a word: the tint alone would say nothing to a screen reader.
            <tr key={row.permission} className={row.overridden ? 'bg-warn-soft' : undefined}>
              <td className={`${TD_CLASS} text-ink`}>{permissionLabel(row.permission)}</td>
              <td className={`${TD_CLASS} text-muted`}>
                {row.roleHas ? S.settings.policyDefaultYes : S.settings.policyDefaultNo}
              </td>
              <td className={`${TD_CLASS} font-semibold text-ink`}>
                {row.effectiveHas ? S.settings.policyDefaultYes : S.settings.policyDefaultNo}
                {row.overridden ? (
                  <span className="font-normal"> · {S.settings.policyEffectiveChanged}</span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  )
}
