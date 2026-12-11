// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import { S, fmt } from '@/i18n'
import { setAccessEnd } from '@/auth/userManagement'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { UsersPanel } from './UsersPanel'

// 2026-12-28 in Bamako: one account ends within the week, one has ended, one ends later.
const SITE = { siteId: 'site-a', timeZone: 'Africa/Bamako' }
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => null,
}))
vi.mock('@/app/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/runtime')>()),
  loadSite: vi.fn(async () => SITE),
}))
const account = (id: string, name: string, accessEndsOn?: string) =>
  ({ id, kind: 'User', name, username: id, role: 'Physician', accessEndsOn }) as unknown as User
const ending = account('interne', 'Interne Coulibaly', '2026-12-31')
const ended = account('remplacant', 'Dr Remplaçant', '2026-12-20')
const later = account('mission', 'Mission Traoré', '2027-03-31')
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(async () => [ending, ended, later]),
  listInactiveUsers: vi.fn(async () => []),
  sessionCan: (session: Session, permission: string) =>
    session.user.role === 'ItAdmin' || permission !== 'user:manage',
}))
vi.mock('@/auth/userPolicy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/userPolicy')>()),
  activeUserPolicyIds: vi.fn(async () => new Set<string>()),
}))
vi.mock('@/auth/userManagement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/userManagement')>()),
  setAccessEnd: vi.fn(async () => ({ ok: true, user: ending })),
}))

const rt = { db: {} } as unknown as AppRuntime
const session = (role: string) =>
  ({
    user: { id: 'u-admin', role, name: 'Admin' },
    ctx: { siteId: 'site-a', deviceId: 'd', userId: 'u-admin', role },
  }) as unknown as Session

describe('an account’s last day in Users', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('marks each temporary account by where it stands', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 28, 12)))
    render(<UsersPanel rt={rt} session={session('ItAdmin')} />)
    expect(
      await screen.findByText(
        fmt(S.settings.usersAccessEnding, { date: formatRecordedDate('2026-12-31') }),
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(fmt(S.settings.usersAccessEnded, { date: formatRecordedDate('2026-12-20') })),
    ).toBeInTheDocument()
    expect(
      screen.getByText(fmt(S.settings.usersAccessUntil, { date: formatRecordedDate('2027-03-31') })),
    ).toBeInTheDocument()
  })

  it('moves the last day from the form, and says it once saved', async () => {
    render(<UsersPanel rt={rt} session={session('ItAdmin')} />)
    fireEvent.click(
      await screen.findByRole('button', { name: `${S.settings.usersAccessEnd} — Interne Coulibaly` }),
    )
    fireEvent.change(screen.getByLabelText(S.settings.usersAccessEndDay), {
      target: { value: '2027-01-15' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.settings.usersAccessEndSave }))
    expect(setAccessEnd).toHaveBeenCalledWith(rt, expect.anything(), 'interne', '2027-01-15')
    expect(
      await screen.findByText(
        fmt(S.settings.usersAccessEndSaved, {
          name: 'Interne Coulibaly',
          date: formatRecordedDate('2027-01-15'),
        }),
      ),
    ).toBeInTheDocument()
  })

  it('removes the last day', async () => {
    render(<UsersPanel rt={rt} session={session('ItAdmin')} />)
    fireEvent.click(
      await screen.findByRole('button', { name: `${S.settings.usersAccessEnd} — Mission Traoré` }),
    )
    fireEvent.click(screen.getByRole('button', { name: S.settings.usersAccessEndClear }))
    expect(setAccessEnd).toHaveBeenCalledWith(rt, expect.anything(), 'mission', null)
  })

  it('offers no access end to a role the server would refuse it to', async () => {
    render(<UsersPanel rt={rt} session={session('MedicalSecretary')} />)
    expect(await screen.findByText('Interne Coulibaly')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: `${S.settings.usersAccessEnd} — Interne Coulibaly` }),
    ).not.toBeInTheDocument()
  })
})
