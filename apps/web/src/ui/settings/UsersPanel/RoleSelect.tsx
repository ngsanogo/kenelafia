import { NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { roleLabel } from '@/auth/roleLabel'
import { CONSULTATION_ROLES, PRACTICE_SERVICE_ROLES } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'

export function RolePicker({
  role,
  onChange,
}: {
  role: User['role']
  onChange: (r: User['role']) => void
}) {
  return <RoleSelect value={role} onChange={onChange} label={S.settings.usersRole} visibleLabel />
}

export function RoleSelect({
  value,
  onChange,
  label,
  visibleLabel = false,
}: {
  value: User['role']
  onChange: (r: User['role']) => void
  label: string
  visibleLabel?: boolean
}) {
  return (
    <NativeSelect
      label={visibleLabel ? label : undefined}
      aria-label={visibleLabel ? undefined : label}
      compact={!visibleLabel}
      value={value}
      onChange={(e) => onChange(e.target.value as User['role'])}
    >
      {[...CONSULTATION_ROLES, ...PRACTICE_SERVICE_ROLES].map((r) => (
        <option key={r} value={r}>
          {roleLabel(r)}
        </option>
      ))}
    </NativeSelect>
  )
}
