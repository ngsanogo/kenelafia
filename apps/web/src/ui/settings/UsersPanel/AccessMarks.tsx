import type { AccessEndState, FacilityMfaUserSummary } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import { Badge, type BadgeTone } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { userAccessEnd } from '@/auth/accessEnd'
import { formatRecordedDate, formatRecordedDateTime } from '@/ui/agenda/agendaFormat'

/** How an account's last day reads: plain while far, a warning within the week. */
function accessEndBadge(state: AccessEndState): { tone: BadgeTone; label: string } {
  if (state === 'ended') return { tone: 'error', label: S.settings.usersAccessEnded }
  if (state === 'ending') return { tone: 'warn', label: S.settings.usersAccessEnding }
  return { tone: 'default', label: S.settings.usersAccessUntil }
}

/** True when {@link AccessMarks} has something to show for this account. */
export function hasAccessMarks(user: User, mfa: FacilityMfaUserSummary | undefined): boolean {
  return (
    Boolean(user.accessEndsOn) ||
    Boolean(mfa?.totpEnrolled) ||
    Boolean(mfa?.passkeyEnrolled) ||
    mfa != null
  )
}

/** What an account's access rests on: its last day, its use, and its second factor when known. */
export function AccessMarks({
  user,
  today,
  mfa,
}: {
  user: User
  today: string
  mfa: FacilityMfaUserSummary | undefined
}) {
  const end = accessEndBadge(userAccessEnd(user, today))
  return (
    <>
      {user.accessEndsOn ? (
        <Badge tone={end.tone}>{fmt(end.label, { date: formatRecordedDate(user.accessEndsOn) })}</Badge>
      ) : null}
      {mfa?.idle ? <Badge tone="error">{S.settings.usersIdle}</Badge> : null}
      {mfa ? (
        <Badge>
          {mfa.lastSuccessfulLoginAt
            ? fmt(S.settings.usersLastLogin, {
                when: formatRecordedDateTime(mfa.lastSuccessfulLoginAt),
              })
            : S.settings.usersNeverLoggedIn}
        </Badge>
      ) : null}
      {mfa?.totpEnrolled ? <Badge>{S.settings.mfaEnrolledBadge}</Badge> : null}
      {mfa?.passkeyEnrolled ? <Badge>{S.settings.mfaPasskeyBadge}</Badge> : null}
    </>
  )
}
