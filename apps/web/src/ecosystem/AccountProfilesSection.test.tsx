// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import type { AccountProfile, AccountProfileInput } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { AccountProfilesSection } from './AccountProfilesSection'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

const HOLDER: AccountProfile = {
  id: '00000000-0000-4000-8000-0000000000b1',
  relationship: 'self',
  family: 'Diallo',
  given: 'Awa',
  phone: '+223 00 00 00 01',
}
const CHILD: AccountProfile = {
  id: '00000000-0000-4000-8000-0000000000b2',
  relationship: 'child',
  family: 'Diallo',
  given: 'Fanta',
  birthDate: '2021-03-14',
}

/** An account whose people live in a list the section reads back after each change. */
function accountOf(initial: AccountProfile[]) {
  let people = [...initial]
  const client = {
    profiles: vi.fn(async () => people),
    addProfile: vi.fn(async (input: AccountProfileInput) => {
      const added = { id: `00000000-0000-4000-8000-00000000000${people.length + 3}`, ...input }
      people = [...people, added]
      return added
    }),
    updateProfile: vi.fn(async (id: string, input: AccountProfileInput) => {
      people = people.map((p) => (p.id === id ? { id, ...input } : p))
      return { id, ...input }
    }),
    removeProfile: vi.fn(async (id: string) => {
      people = people.filter((p) => p.id !== id)
    }),
  }
  return client
}

const mount = (client: ReturnType<typeof accountOf>) =>
  render(<AccountProfilesSection client={client as unknown as EcosystemClient} />)

const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the people an account books for', () => {
  it('lists the holder, then adds a relative once the birth date is given', async () => {
    const client = accountOf([HOLDER])
    mount(client)
    expect(await screen.findByText('Awa Diallo')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.ecosystem.profileAddSelf })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileAdd }))
    fireEvent.change(field(S.ecosystem.profileFamily), { target: { value: 'Diallo' } })
    fireEvent.change(field(S.ecosystem.profileGiven), { target: { value: 'Fanta' } })
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileSave }))
    expect(await screen.findByText(S.ecosystem.profileInvalid.birthDate)).toBeInTheDocument()
    expect(client.addProfile).not.toHaveBeenCalled()

    fireEvent.change(field(S.ecosystem.profileBirthDate), { target: { value: '2021-03-14' } })
    fireEvent.change(field(S.ecosystem.relationshipLabel), { target: { value: 'child' } })
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileSave }))

    expect(await screen.findByText('Fanta Diallo')).toBeInTheDocument()
    expect(client.addProfile).toHaveBeenCalledWith({
      relationship: 'child',
      family: 'Diallo',
      given: 'Fanta',
      birthDate: '2021-03-14',
    })
  })

  it('asks the holder for a number to text before saving their details', async () => {
    const client = accountOf([])
    mount(client)
    expect(await screen.findByText(S.ecosystem.profilesEmpty)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileAddSelf }))
    expect(
      screen.queryByLabelText(new RegExp(`^${S.ecosystem.relationshipLabel}`)),
    ).not.toBeInTheDocument()
    fireEvent.change(field(S.ecosystem.profileFamily), { target: { value: 'Diallo' } })
    fireEvent.change(field(S.ecosystem.profileGiven), { target: { value: 'Awa' } })
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileSave }))
    expect(await screen.findByText(S.ecosystem.profileInvalid.phone)).toBeInTheDocument()

    fireEvent.change(field(S.ecosystem.profilePhone), { target: { value: '+223 00 00 00 01' } })
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileSave }))
    await waitFor(() =>
      expect(client.addProfile).toHaveBeenCalledWith({
        relationship: 'self',
        family: 'Diallo',
        given: 'Awa',
        phone: '+223 00 00 00 01',
      }),
    )
    expect(await screen.findByText('Awa Diallo')).toBeInTheDocument()
  })

  it('edits a relative, and removes one only once the person confirms', async () => {
    const client = accountOf([HOLDER, CHILD])
    mount(client)
    fireEvent.click(
      await screen.findByRole('button', {
        name: fmt(S.ecosystem.profileEditNamed, { name: 'Fanta Diallo' }),
      }),
    )
    fireEvent.change(field(S.ecosystem.profileGiven), { target: { value: 'Fatoumata' } })
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileSave }))
    expect(await screen.findByText('Fatoumata Diallo')).toBeInTheDocument()
    expect(client.updateProfile).toHaveBeenCalledWith(CHILD.id, {
      relationship: 'child',
      family: 'Diallo',
      given: 'Fatoumata',
      birthDate: '2021-03-14',
    })

    const remove = screen.getByRole('button', {
      name: fmt(S.ecosystem.profileRemoveNamed, { name: 'Fatoumata Diallo' }),
    })
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    fireEvent.click(remove)
    await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(1))
    expect(client.removeProfile).not.toHaveBeenCalled()

    vi.spyOn(window, 'confirm').mockReturnValueOnce(true)
    fireEvent.click(remove)
    await waitFor(() => expect(screen.queryByText('Fatoumata Diallo')).not.toBeInTheDocument())
    expect(client.removeProfile).toHaveBeenCalledWith(CHILD.id)
  })

  it('says why the server refused, in the section’s own words', async () => {
    const client = accountOf([HOLDER])
    client.addProfile.mockRejectedValueOnce(new EcosystemRequestError('ecosystem.profiles_full'))
    mount(client)
    fireEvent.click(await screen.findByRole('button', { name: S.ecosystem.profileAdd }))
    fireEvent.change(field(S.ecosystem.profileFamily), { target: { value: 'Diallo' } })
    fireEvent.change(field(S.ecosystem.profileGiven), { target: { value: 'Fanta' } })
    fireEvent.change(field(S.ecosystem.profileBirthDate), { target: { value: '2021-03-14' } })
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.profileSave }))

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText(S.ecosystem.profilesFull)).toBeInTheDocument()
  })
})
