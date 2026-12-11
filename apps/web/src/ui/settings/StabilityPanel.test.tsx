// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import type { AppRuntime } from '@/app/runtime'
import { recordTelemetry, resetTelemetryEpochCache } from '@/telemetry/store'
import * as telemetryPush from '@/sync/telemetryPush'
import { clearSyncToken, savePersonSession, saveSyncToken } from '@/sync/config'
import { StabilityPanel } from './StabilityPanel'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

function rt(): AppRuntime {
  return { db } as unknown as AppRuntime
}

beforeEach(() => {
  resetTelemetryEpochCache()
  dbName = `test-stability-${dbCounter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  db.close()
  await Dexie.delete(dbName)
})

describe('StabilityPanel', () => {
  /**
   * "No data" and "zero crashes" must not look the same. Collapsing them would turn a collector
   * that never started into a reassuring green panel — the failure mode `AuditPanel` documents at
   * length: absence of evidence displayed as evidence of absence.
   */
  it('says there is NO DATA when nothing has been measured', async () => {
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByText(/aucune mesure/i)).toBeInTheDocument()
    })
    expect(screen.queryByText(/aucun incident/i)).not.toBeInTheDocument()
  })

  it('says there is NO INCIDENT when the workstation ran clean', async () => {
    await recordTelemetry(db, {
      code: 'module.opened',
      module: 'patients',
      role: 'Physician',
      at: new Date().toISOString(),
    })
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByText(/aucun incident/i)).toBeInTheDocument()
    })
    expect(screen.queryByText(/aucune mesure/i)).not.toBeInTheDocument()
  })

  it('shows crashes and unclean restarts once they happen', async () => {
    const at = new Date().toISOString()
    await recordTelemetry(db, { code: 'error.boundary', errorName: 'TypeError', module: 'agenda', at })
    await recordTelemetry(db, { code: 'error.boundary', errorName: 'TypeError', module: 'agenda', at })
    await recordTelemetry(db, { code: 'app.unclean_restart', duration: 'gte10s', at })

    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByTestId('stability-Plantages')).toHaveTextContent('2')
    })
    expect(screen.getByTestId('stability-Redémarrages après coupure')).toHaveTextContent('1')
    expect(screen.queryByText(/aucun incident/i)).not.toBeInTheDocument()
    // The error breakdown is what makes the number actionable.
    expect(screen.getByText('TypeError')).toBeInTheDocument()
  })

  /**
   * A read that throws must read as a failure. Showing an empty panel would claim the workstation
   * is healthy on exactly the evidence we failed to obtain.
   */
  it('shows a failed read AS a failure, never as an empty all-clear', async () => {
    vi.spyOn(db.telemetry, 'toArray').mockRejectedValue(new Error('boom'))
    vi.spyOn(db.telemetry, 'where').mockImplementation(() => {
      throw new Error('boom')
    })
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/impossible de lire/i)
    })
    expect(screen.queryByText(/aucune mesure/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/aucun incident/i)).not.toBeInTheDocument()
  })

  /**
   * The wording must track reality: counters reach the establishment's server, so the copy says
   * "inside your establishment", not "stay on this workstation" — a user could reasonably rely on
   * that sentence being true.
   */
  it('states plainly where the measurements do and do not go', async () => {
    await recordTelemetry(db, {
      code: 'app.start',
      navigation: 'navigate',
      at: new Date().toISOString(),
    })
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByText(/restent dans votre établissement/i)).toBeInTheDocument()
    })
  })
})

describe('StabilityPanel — establishment section', () => {
  /**
   * A solo practice is answered by the local counters alone, but nobody at the front desk can
   * otherwise know the consulting room's tablet crashes every morning.
   */
  it('lists what the other workstations reported', async () => {
    vi.spyOn(telemetryPush, 'fetchEstablishmentTelemetry').mockResolvedValue([
      {
        day: '2026-07-18',
        code: 'app.unclean_restart',
        module: '-',
        role: '-',
        errorName: '-',
        count: 4,
      },
    ])
    await recordTelemetry(db, {
      code: 'app.start',
      navigation: 'navigate',
      at: new Date().toISOString(),
    })
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByText('app.unclean_restart')).toBeInTheDocument()
    })
    expect(screen.getByText(/4 fois/)).toBeInTheDocument()
  })

  /**
   * Being offline is the normal degraded mode here, not an anomaly — so a server that cannot be
   * reached must never read as "no workstation reported anything". That would turn an unreachable
   * server into a clean bill of health for the whole establishment.
   */
  it('shows an unreachable server as an error, never as an empty establishment', async () => {
    vi.spyOn(telemetryPush, 'fetchEstablishmentTelemetry').mockRejectedValue(new Error('offline'))
    await recordTelemetry(db, {
      code: 'app.start',
      navigation: 'navigate',
      at: new Date().toISOString(),
    })
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByText(/impossible de lire les compteurs de l/i)).toBeInTheDocument()
    })
    expect(screen.queryByText(/aucun poste n/i)).not.toBeInTheDocument()
  })

  /**
   * The read is the administrator's, made with this workstation's credentials for this facility —
   * made with none, every Settings load would answer 401 even though the server is up.
   */
  it('reads the establishment’s counters with this workstation’s credentials', async () => {
    saveSyncToken('device-token', 'site-1')
    savePersonSession('person-session', 'site-1')
    const requests: { url: string; headers: Headers }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(input), headers: new Headers(init?.headers) })
        return Promise.resolve(
          Response.json({
            counters: [
              {
                day: '2026-10-14',
                code: 'error.boundary',
                module: 'agenda',
                role: '-',
                errorName: 'TypeError',
                count: 3,
              },
            ],
          }),
        )
      }),
    )
    await recordTelemetry(db, {
      code: 'app.start',
      navigation: 'navigate',
      at: new Date().toISOString(),
    })
    try {
      render(<StabilityPanel rt={rt()} siteId="site-1" />)
      await waitFor(() => {
        expect(screen.getByText(/3 fois/)).toBeInTheDocument()
      })
      const read = requests.find((r) => r.url.endsWith('/api/v1/sync/telemetry'))
      expect(read?.headers.get('Authorization')).toBe('Bearer device-token')
      expect(read?.headers.get('X-Person-Session')).toBe('person-session')
    } finally {
      vi.unstubAllGlobals()
      clearSyncToken('site-1')
    }
  })

  it('keeps the LOCAL counters readable when the server is unreachable', async () => {
    vi.spyOn(telemetryPush, 'fetchEstablishmentTelemetry').mockRejectedValue(new Error('offline'))
    const at = new Date().toISOString()
    await recordTelemetry(db, { code: 'error.boundary', errorName: 'TypeError', at })
    render(<StabilityPanel rt={rt()} siteId="site-1" />)
    await waitFor(() => {
      expect(screen.getByTestId('stability-Plantages')).toHaveTextContent('1')
    })
  })
})
