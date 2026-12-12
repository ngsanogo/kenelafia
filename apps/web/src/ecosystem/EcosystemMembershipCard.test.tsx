// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { User } from '@kenelafia/domain/entities'
import { linkMembershipAccount } from '@/api/facility'
import { listActiveUsers } from '@/auth/session'
import { S } from '@/i18n'
import { EcosystemMembershipCard } from './EcosystemMembershipCard'

vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  linkMembershipAccount: vi.fn(async () => undefined),
}))

const rt = { db: {} } as unknown as AppRuntime
const admin = { id: 'u-admin', name: 'Awa Coulibaly', role: 'ItAdmin' } as User
const doctor = { id: 'u-doc', name: 'Moussa Keita', role: 'Physician' } as User

describe('EcosystemMembershipCard', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('offers an account added in the panel beside it, and says that the link waits for the person', async () => {
    vi.mocked(listActiveUsers).mockResolvedValueOnce([admin]).mockResolvedValue([admin, doctor])
    const { rerender } = render(<EcosystemMembershipCard rt={rt} siteId="site-a" accountsRead={0} />)
    await screen.findByRole('option', { name: /Awa Coulibaly/ })
    expect(screen.queryByRole('option', { name: /Moussa Keita/ })).not.toBeInTheDocument()

    rerender(<EcosystemMembershipCard rt={rt} siteId="site-a" accountsRead={1} />)
    await screen.findByRole('option', { name: /Moussa Keita/ })
    fireEvent.change(screen.getByLabelText(S.ecosystem.facilityUser), { target: { value: 'u-doc' } })
    fireEvent.change(screen.getByLabelText(S.ecosystem.login), { target: { value: 'moussa' } })
    const link = screen.getByRole('button', { name: S.ecosystem.linkMembership })
    fireEvent.submit(link.closest('form') as HTMLFormElement)

    expect(await screen.findByText(S.ecosystem.linkMembershipDone)).toBeInTheDocument()
    expect(linkMembershipAccount).toHaveBeenCalledWith('site-a', 'u-doc', 'moussa')
  })
})
