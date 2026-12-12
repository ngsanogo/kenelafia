// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Role } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { updateSiteSettings } from '@/repo/siteSettings'
import { FacilityClockPanel } from './FacilityClockPanel'

vi.mock('@/repo/siteSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/siteSettings')>()),
  updateSiteSettings: vi.fn(async (_db: unknown, patch: Record<string, unknown>) => ({
    siteId: 'site-a',
    ...patch,
  })),
}))

const rt = { db: {} } as unknown as AppRuntime
const ADMIN: Role = 'ItAdmin'

describe('facility time zone and calling code', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('says online booking stays closed until a zone is saved, and saves the zone chosen', async () => {
    const onSiteUpdated = vi.fn()
    render(
      <FacilityClockPanel
        rt={rt}
        site={{ siteId: 'site-a' } as SiteSingleton}
        role={ADMIN}
        onSiteUpdated={onSiteUpdated}
      />,
    )
    expect(screen.getByText(/la prise de rendez-vous en ligne reste fermée/)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: /Fuseau horaire/ }), {
      target: { value: 'Africa/Bamako' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Indicatif téléphonique du pays' }), {
      target: { value: '+223' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await vi.waitFor(() => expect(onSiteUpdated).toHaveBeenCalled())
    expect(updateSiteSettings).toHaveBeenCalledWith(
      rt.db,
      { timeZone: 'Africa/Bamako', callingCode: '+223' },
      'ItAdmin',
    )
  })

  it('saves the name of the national identity number, and empties it', async () => {
    const save = async (value: string) => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Nom du numéro national d’identité' }), {
        target: { value },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
      await vi.waitFor(() => expect(updateSiteSettings).toHaveBeenCalled())
      return vi.mocked(updateSiteSettings).mock.lastCall?.[1]
    }
    const site = { siteId: 'site-a', timeZone: 'Africa/Nouakchott' } as SiteSingleton
    const props = { rt, role: ADMIN, onSiteUpdated: vi.fn() }
    render(<FacilityClockPanel {...props} site={site} />)
    expect(await save(' NNI ')).toMatchObject({ nationalIdName: 'NNI' })
    cleanup()
    vi.clearAllMocks()
    render(<FacilityClockPanel {...props} site={{ ...site, nationalIdName: 'NNI' }} />)
    expect(await save('')).toMatchObject({ nationalIdName: '' })
  })

  it('refuses a calling code without its plus and does not save it', () => {
    render(
      <FacilityClockPanel
        rt={rt}
        site={{ siteId: 'site-a', timeZone: 'Africa/Bamako' } as SiteSingleton}
        role={ADMIN}
        onSiteUpdated={vi.fn()}
      />,
    )
    expect(screen.queryByText(/la prise de rendez-vous en ligne reste fermée/)).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Indicatif téléphonique du pays' }), {
      target: { value: '223' },
    })
    expect(screen.getByText('Un indicatif commence par + suivi de 1 à 4 chiffres.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled()
    expect(updateSiteSettings).not.toHaveBeenCalled()
  })
})
