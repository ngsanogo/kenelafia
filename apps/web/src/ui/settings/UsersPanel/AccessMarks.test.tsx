// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import type { FacilityMfaUserSummary } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import { S, fmt } from '@/i18n'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { AccessMarks, hasAccessMarks } from './AccessMarks'

afterEach(() => cleanup())

const user = { id: 'u1', accessEndsOn: undefined } as User
const stamped: FacilityMfaUserSummary = {
  userId: 'u1',
  username: 'awa',
  name: 'Awa',
  mfaMode: 'inherit',
  totpEnrolled: false,
  passkeyEnrolled: false,
  lastSuccessfulLoginAt: '2026-11-20T08:15:00.000Z',
}

describe('AccessMarks', () => {
  it('names the last successful sign-in so an idle cut-off is operable', () => {
    render(<AccessMarks user={user} today="2026-11-29" mfa={stamped} />)
    expect(
      screen.getByText(
        fmt(S.settings.usersLastLogin, {
          when: formatRecordedDateTime('2026-11-20T08:15:00.000Z'),
        }),
      ),
    ).toBeInTheDocument()
  })

  it('says when the person has never signed in', () => {
    render(
      <AccessMarks user={user} today="2026-11-29" mfa={{ ...stamped, lastSuccessfulLoginAt: null }} />,
    )
    expect(screen.getByText(S.settings.usersNeverLoggedIn)).toBeInTheDocument()
  })

  it('hasAccessMarks is true once the server answered a roster row, even with no MFA factor', () => {
    expect(hasAccessMarks(user, { ...stamped, lastSuccessfulLoginAt: null })).toBe(true)
    expect(hasAccessMarks(user, undefined)).toBe(false)
  })
})
