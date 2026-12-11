// @vitest-environment jsdom
/** Pins home search submit → `/annuaire` with the typed fields (must navigate). */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { patientFr } from '@kenelafia/i18n/patient/fr'
import { HomePage } from './HomePage'
import type { DirectoryApi } from './api'

function directoryWith(cities: string[]): DirectoryApi {
  return {
    search: vi.fn().mockResolvedValue({ entries: [], truncated: false }),
    cities: vi.fn().mockResolvedValue({ cities }),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('HomePage', () => {
  it('sends a specialty and city search to the directory', () => {
    const assign = vi.fn()
    const previous = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...previous, assign },
    })

    render(<HomePage directory={directoryWith([])} />)
    fireEvent.change(screen.getByRole('combobox', { name: patientFr.directory.specialty }), {
      target: { value: 'general-practice' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: patientFr.home.where }), {
      target: { value: 'Demo' },
    })
    fireEvent.click(screen.getByRole('button', { name: patientFr.directory.search }))

    expect(assign).toHaveBeenCalledWith('/annuaire?ville=Demo&specialite=general-practice')
    Object.defineProperty(window, 'location', { configurable: true, value: previous })
  })

  it('names the search fields without a second line of labels', () => {
    render(<HomePage directory={directoryWith([])} />)
    // Visible labels omitted: aria-label / placeholder already name the fields.
    expect(screen.queryByText(patientFr.directory.specialty)).not.toBeInTheDocument()
    expect(screen.queryByText(patientFr.home.where)).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: patientFr.directory.specialty })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: patientFr.home.where })).toBeInTheDocument()
  })

  it('offers the patient and professional doors, and paired utility icons, in the chrome', () => {
    render(<HomePage directory={directoryWith([])} />)
    const nav = screen.getByRole('navigation', { name: patientFr.home.nav })
    expect(nav.querySelector(`a[href="/pro/compte"]`)).toHaveTextContent(patientFr.home.patient)
    expect(nav.querySelector(`a[href="/professionnels"]`)).toHaveTextContent(patientFr.home.professional)
    // Icon-only: accessible name yes, painted label no.
    expect(within(nav).getByRole('button', { name: patientFr.languageMenu })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: patientFr.appearance.menu })).toBeInTheDocument()
    expect(within(nav).queryByText(patientFr.languageMenu)).not.toBeInTheDocument()
    expect(within(nav).queryByText(patientFr.appearance.menu)).not.toBeInTheDocument()
    // Foot is legal links only — no second account door.
    expect(
      screen.getByRole('navigation', { name: patientFr.legal.navLabel }).querySelectorAll('a'),
    ).toHaveLength(4)
  })

  it('offers as one-tap searches the cities the directory lists, and none it does not', async () => {
    const assign = vi.fn()
    const previous = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...previous, assign },
    })

    render(<HomePage directory={directoryWith(['Bamako', 'Dakar'])} />)
    const chips = await screen.findByRole('list', { name: patientFr.home.cities })
    expect(
      within(chips)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Bamako', 'Dakar'])
    expect(screen.queryByRole('button', { name: 'Lima' })).toBeNull()
    fireEvent.click(within(chips).getByRole('button', { name: 'Dakar' }))

    expect(assign).toHaveBeenCalledWith('/annuaire?ville=Dakar')
    Object.defineProperty(window, 'location', { configurable: true, value: previous })
  })

  it('offers no city at all while the directory cannot answer, and names the offline state', async () => {
    const directory = directoryWith([])
    directory.cities = vi.fn().mockRejectedValue(new Error('offline'))
    render(<HomePage directory={directory} />)
    expect(
      await screen.findByRole('heading', { name: patientFr.home.offlineCitiesTitle }),
    ).toBeInTheDocument()
    expect(screen.getByText(patientFr.home.offlineCitiesBody)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: patientFr.home.cities })).toBeNull()
    expect(screen.queryByText(patientFr.home.emptyCitiesTitle)).toBeNull()
    expect(screen.getByRole('button', { name: patientFr.directory.search })).toBeInTheDocument()
  })

  it('asks the server for its cities once, however often the page renders', async () => {
    // No injected client: real fetch path, as the patient bundle mounts.
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ cities: ['Bamako'] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const { rerender } = render(<HomePage />)
      await screen.findByRole('list', { name: patientFr.home.cities })
      rerender(<HomePage />)
      fireEvent.change(screen.getByRole('textbox', { name: patientFr.home.where }), {
        target: { value: 'Ba' },
      })
      await new Promise((resolve) => setTimeout(resolve, 50))

      const citiesCalls = fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith('/api/v1/directory/cities'),
      )
      expect(citiesCalls).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
