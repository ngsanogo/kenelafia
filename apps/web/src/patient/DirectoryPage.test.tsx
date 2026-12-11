// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { useEffect } from 'react'
import type {
  BoundingBox,
  DirectoryEntry,
  DirectoryQuery,
  DirectoryResponse,
} from '@kenelafia/api-contract'
import { patientFr as P } from '@kenelafia/i18n/patient/fr'
import type { DirectoryApi } from './api'
import { DirectoryPage } from './DirectoryPage'

vi.mock('./DirectoryMap', () => {
  function MockDirectoryMap({ onBounds }: { onBounds: (box: BoundingBox) => void }) {
    useEffect(() => {
      onBounds({ north: 14, south: 12, east: -5, west: -8 })
    }, [onBounds])
    return <div role="region" aria-label={P.directory.mapRegion} />
  }
  return { default: MockDirectoryMap, DirectoryMap: MockDirectoryMap }
})

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

const enfants: DirectoryEntry = {
  siteId: 'cab-enfants',
  siteName: 'Cabinet Enfants',
  city: 'Ségou',
  specialties: ['pediatrics'],
  firstOpening: '2026-10-13T09:00:00',
  paymentMethods: ['cash'],
  languages: ['fr'],
}

function apiAnswering(answer: (query: DirectoryQuery) => DirectoryResponse) {
  const asked: DirectoryQuery[] = []
  const api: DirectoryApi = {
    search: vi.fn(async (query: DirectoryQuery) => {
      asked.push(query)
      return answer(query)
    }),
    cities: vi.fn(async () => ({ cities: [] })),
  }
  return { api, asked }
}

describe('the directory of facilities', () => {
  it('searches what the address names, and lists each facility with its first free time', async () => {
    window.history.replaceState(null, '', '/annuaire?ville=S%C3%A9gou&specialite=pediatrics')
    const { api, asked } = apiAnswering(() => ({ entries: [enfants], truncated: false }))
    render(<DirectoryPage api={api} />)
    expect(
      await screen.findByRole('heading', { name: 'Pédiatrie à Ségou', level: 1 }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Cabinet Enfants' })).toBeInTheDocument()
    expect(asked).toEqual([{ city: 'Ségou', specialty: 'pediatrics' }])
    expect(screen.getByRole('textbox', { name: P.home.where })).toHaveValue('Ségou')
    expect(screen.queryByText(P.home.where)).not.toBeInTheDocument()
    expect(screen.queryByText(P.directory.specialty)).not.toBeInTheDocument()
    expect(screen.getByText(P.directory.resultsOne)).toBeInTheDocument()
    expect(screen.getByText('mardi 13 octobre · 09:00')).toBeInTheDocument()
    expect(screen.getByText(P.directory.nextSlot)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.profile.book })).toHaveAttribute(
      'href',
      '/rdv/cab-enfants',
    )
  })

  it('keeps a new search in the address, and says when nothing matches', async () => {
    window.history.replaceState(null, '', '/annuaire')
    const { api, asked } = apiAnswering((query) =>
      query.city ? { entries: [], truncated: false } : { entries: [enfants], truncated: true },
    )
    render(<DirectoryPage api={api} />)
    expect(await screen.findByText(P.directory.truncated)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: P.home.where }), {
      target: { value: 'Kayes' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: P.directory.specialty }), {
      target: { value: 'dentistry' },
    })
    fireEvent.click(screen.getByRole('button', { name: P.directory.search }))
    expect(await screen.findByText(P.directory.none)).toBeInTheDocument()
    expect(asked).toEqual([{}, { city: 'Kayes', specialty: 'dentistry' }])
    expect(window.location.pathname + window.location.search).toBe(
      '/annuaire?ville=Kayes&specialite=dentistry',
    )
  })

  it('reads a specialty it does not know as no filter, and keeps the city', async () => {
    window.history.replaceState(null, '', '/annuaire?ville=Kayes&specialite=astrology')
    const { api, asked } = apiAnswering(() => ({ entries: [], truncated: false }))
    render(<DirectoryPage api={api} />)
    expect(await screen.findByText(P.directory.none)).toBeInTheDocument()
    expect(asked).toEqual([{ city: 'Kayes' }])
  })

  it('opens the map view and searches the viewport when asked', async () => {
    const mapped: DirectoryEntry = {
      ...enfants,
      latitude: 13.43,
      longitude: -6.27,
    }
    window.history.replaceState(null, '', '/annuaire?ville=S%C3%A9gou')
    const { api, asked } = apiAnswering(() => ({ entries: [mapped], truncated: false }))
    render(<DirectoryPage api={api} />)
    expect(await screen.findByRole('heading', { name: 'Cabinet Enfants' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: P.directory.viewMap }))
    expect(await screen.findByRole('region', { name: P.directory.mapRegion })).toBeInTheDocument()
    const searchArea = await screen.findByRole('button', { name: P.directory.searchArea })
    fireEvent.click(searchArea)
    expect(
      await screen.findByRole('heading', { name: P.directory.headingArea, level: 1 }),
    ).toBeInTheDocument()
    const areaQuery = asked.find((q) => q.box !== undefined)
    expect(areaQuery?.box).toEqual(
      expect.objectContaining({
        north: expect.any(Number),
        south: expect.any(Number),
        east: expect.any(Number),
        west: expect.any(Number),
      }),
    )
    expect(areaQuery?.city).toBeUndefined()
    expect(window.location.search).toMatch(/nord=/)
  })
})
