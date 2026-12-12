// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { ActivityReportPanel } from './ActivityReportPanel'

const mocks = vi.hoisted(() => ({
  loadActivityReportSources: vi.fn(),
}))

vi.mock('@/repo/activity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/activity')>()
  return {
    ...actual,
    loadActivityReportSources: mocks.loadActivityReportSources,
  }
})

vi.mock('@/auth/practitioners', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/practitioners')>()),
  staffNames: async () => new Map([['dr-a', 'Dr Awa Sangaré']]),
}))

const ENCOUNTER = {
  id: 'enc-1',
  kind: 'Encounter',
  patientId: 'p1',
  status: 'finished',
  periodStart: '2026-10-05',
  createdAt: '2026-10-05T09:20:00.000Z',
  type: { text: 'Consultation' },
  performers: [{ practitionerId: 'dr-a', role: 'primary' }],
  createdBy: 'dr-a',
  updatedAt: '2026-10-05T09:20:00.000Z',
  updatedAtHlc: 'x',
  del: 0,
}

function site(): SiteSingleton {
  return { name: 'Cabinet Demo' } as SiteSingleton
}

beforeEach(() => {
  // Panel defaults to the current calendar month; pin so October fixtures stay in range.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T10:00:00'))
  mocks.loadActivityReportSources.mockReset()
  mocks.loadActivityReportSources.mockResolvedValue({
    encounters: [ENCOUNTER],
    appointments: [
      {
        id: 'a1',
        kind: 'Appointment',
        patientId: 'p1',
        programId: 'general-medicine',
        status: 'completed',
        scheduledStart: '2026-10-05T09:00:00',
        checkedInAt: '2026-10-05T09:05:00.000Z',
        practitionerId: 'dr-a',
        appointmentType: 'consultation',
        encounterId: 'enc-1',
        createdAt: '2026-10-01T00:00:00.000Z',
        createdBy: 'desk',
        updatedAt: '2026-10-05T09:20:00.000Z',
        updatedAtHlc: 'x',
        del: 0,
      },
    ],
    unavailabilities: [],
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ActivityReportPanel (RAP-01)', () => {
  it('computes the activity report for the selected period', async () => {
    render(<ActivityReportPanel rt={{} as AppRuntime} site={site()} />)

    fireEvent.click(screen.getByRole('button', { name: S.activity.compute }))

    await waitFor(() => {
      expect(screen.getByText(S.activity.visitTotal)).toBeInTheDocument()
    })
    expect(mocks.loadActivityReportSources).toHaveBeenCalled()
  })

  it('never shows a count below the floor: one visit reads "< 5", not "1"', async () => {
    render(<ActivityReportPanel rt={{} as AppRuntime} site={site()} />)
    fireEvent.click(screen.getByRole('button', { name: S.activity.compute }))
    await waitFor(() => expect(screen.getByText(S.activity.visitTotal)).toBeInTheDocument())
    // The fixture holds a single visit: the total and every table are suppressed.
    expect(screen.getAllByText('< 5').length).toBeGreaterThan(0)
    expect(screen.getByText(/regroupés ou masqués/)).toBeInTheDocument()
    expect(screen.queryByText('dr-a')).not.toBeInTheDocument()
  })

  it('names the clinicians and writes the days out, never an account id', async () => {
    mocks.loadActivityReportSources.mockResolvedValue({
      encounters: ['dr-a', 'dr-gone'].flatMap((practitionerId) =>
        Array.from({ length: 6 }, (_, i) => ({
          ...ENCOUNTER,
          id: `${practitionerId}-${i}`,
          performers: [{ practitionerId, role: 'primary' }],
        })),
      ),
      appointments: [],
      unavailabilities: [],
    })
    render(<ActivityReportPanel rt={{} as AppRuntime} site={site()} />)
    fireEvent.click(screen.getByRole('button', { name: S.activity.compute }))
    expect(await screen.findByText('Dr Awa Sangaré')).toBeInTheDocument()
    expect(screen.getByText(S.activity.unknownClinician)).toBeInTheDocument()
    expect(screen.getByText('5 oct. 2026')).toBeInTheDocument()
    expect(screen.queryByText(/dr-a|dr-gone|2026-10-05/)).not.toBeInTheDocument()
  })

  it('shows an alert when the load fails', async () => {
    mocks.loadActivityReportSources.mockRejectedValueOnce(new Error('disk'))
    render(<ActivityReportPanel rt={{} as AppRuntime} site={site()} />)

    fireEvent.click(screen.getByRole('button', { name: S.activity.compute }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(S.activity.loadError)
    })
  })
})
