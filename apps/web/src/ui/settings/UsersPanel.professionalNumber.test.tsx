// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import { S, fmt } from '@/i18n'
import { setProfessionalNumber } from '@/auth/userManagement'
import { UsersPanel } from './UsersPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => null,
}))
vi.mock('@/app/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/runtime')>()),
  loadSite: vi.fn(async () => ({ siteId: 'site-a', timeZone: 'Africa/Bamako' })),
}))
const account = (id: string, name: string, role: string, professionalNumber?: string) =>
  ({ id, kind: 'User', name, username: id, role, professionalNumber }) as unknown as User
const owner = account('u-admin', 'Dr Titulaire', 'ItAdmin')
const midwife = account('sf', 'Awa Diarra', 'Midwife', 'SF-22')
const cashier = account('caisse', 'Ousmane Keïta', 'Cashier')
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(async () => [owner, midwife, cashier]),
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
  setProfessionalNumber: vi.fn(async () => ({ ok: true, user: owner })),
}))

const rt = { db: {} } as unknown as AppRuntime
const session = (role: string) =>
  ({
    user: { id: 'u-admin', role, name: 'Dr Titulaire' },
    ctx: { siteId: 'site-a', deviceId: 'd', userId: 'u-admin', role },
  }) as unknown as Session
const action = (name: string) => `${S.settings.usersNumber} — ${name}`

describe('professional numbers in Users', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the number, and records one on the administrator’s own account', async () => {
    render(<UsersPanel rt={rt} session={session('ItAdmin')} />)
    expect(
      await screen.findByText(fmt(S.documents.professionalNumber, { number: 'SF-22' })),
    ).toBeInTheDocument()

    // Nothing is ever printed over a cashier's name.
    expect(screen.queryByRole('button', { name: action('Ousmane Keïta') })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: action('Dr Titulaire') }))
    fireEvent.change(screen.getByRole('textbox', { name: S.settings.usersNumber }), {
      target: { value: 'M-1234' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))

    expect(setProfessionalNumber).toHaveBeenCalledWith(rt, expect.anything(), 'u-admin', 'M-1234')
    expect(
      await screen.findByText(fmt(S.settings.usersNumberSaved, { name: 'Dr Titulaire' })),
    ).toBeInTheDocument()
  })

  it('offers it to no one the server would refuse', async () => {
    render(<UsersPanel rt={rt} session={session('MedicalSecretary')} />)
    expect(await screen.findByText('Awa Diarra')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: action('Awa Diarra') })).toBeNull()
    expect(screen.queryByRole('button', { name: action('Dr Titulaire') })).toBeNull()
  })
})
