// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { SystemHealthResponse } from '@kenelafia/api-contract'
import { PlatformHealthTab } from './PlatformHealthTab'

const fetchPlatformSystemHealth = vi.hoisted(() => vi.fn())
vi.mock('@/api/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/platform')>()),
  fetchPlatformSystemHealth,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PlatformHealthTab', () => {
  it('shows each component up and the overall OK badge', async () => {
    fetchPlatformSystemHealth.mockResolvedValue({
      status: 'ok',
      version: '0.1.0',
      serverTime: '2026-07-18T10:00:00.000Z',
      backupMaxAgeSeconds: 172800,
      components: [
        { name: 'database', state: 'up', latencyMs: 3 },
        { name: 'storage', state: 'up', latencyMs: 12 },
      ],
    } satisfies SystemHealthResponse)
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.overallOk)).toBeInTheDocument())
    expect(screen.getByText(S.systemHealth.componentDatabase)).toBeInTheDocument()
    expect(screen.getByText(S.systemHealth.componentStorage)).toBeInTheDocument()
    expect(screen.getByText(S.systemHealth.scopeHint)).toBeInTheDocument()
    expect(screen.getByText(S.systemHealth.offsiteNotMonitoredHint)).toBeInTheDocument()
    // Both components online → two "up" badges.
    expect(screen.getAllByText(S.systemHealth.stateUp)).toHaveLength(2)
  })

  it('marks the site degraded and storage unreachable when the store is down', async () => {
    fetchPlatformSystemHealth.mockResolvedValue({
      status: 'degraded',
      version: '0.1.0',
      serverTime: '2026-07-18T10:00:00.000Z',
      backupMaxAgeSeconds: 172800,
      components: [
        { name: 'database', state: 'up', latencyMs: 2 },
        { name: 'storage', state: 'down', latencyMs: 3000 },
      ],
    } satisfies SystemHealthResponse)
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.overallDegraded)).toBeInTheDocument())
    expect(screen.getByText(S.systemHealth.stateDown)).toBeInTheDocument()
  })

  it('shows the disabled hint when attachment storage is not configured', async () => {
    fetchPlatformSystemHealth.mockResolvedValue({
      status: 'ok',
      version: '0.1.0',
      serverTime: '2026-07-18T10:00:00.000Z',
      backupMaxAgeSeconds: 172800,
      components: [
        { name: 'database', state: 'up', latencyMs: 2 },
        { name: 'storage', state: 'disabled' },
      ],
    } satisfies SystemHealthResponse)
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.stateDisabled)).toBeInTheDocument())
    expect(screen.getByText(S.systemHealth.storageDisabledHint)).toBeInTheDocument()
  })

  it('renders backup freshness and disk headroom with their own wording', async () => {
    fetchPlatformSystemHealth.mockResolvedValue({
      status: 'ok',
      version: '0.1.0',
      serverTime: '2026-07-18T10:00:00.000Z',
      backupMaxAgeSeconds: 172800,
      components: [
        { name: 'database', state: 'up', latencyMs: 2 },
        { name: 'storage', state: 'up', latencyMs: 5 },
        { name: 'backup', state: 'up', ageSeconds: 3600 },
        { name: 'disk', state: 'up', freeBytes: 40_000_000_000, totalBytes: 50_000_000_000 },
      ],
    } satisfies SystemHealthResponse)
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.componentBackup)).toBeInTheDocument())
    expect(screen.getByText(S.systemHealth.componentDisk)).toBeInTheDocument()
    expect(screen.getByText(S.systemHealth.backupUpToDate)).toBeInTheDocument()
    expect(screen.getByText(S.systemHealth.diskOk)).toBeInTheDocument()
    expect(
      screen.getByText(
        S.systemHealth.backupAgeWithThreshold(
          S.systemHealth.relativeHours(1),
          S.systemHealth.relativeDays(2),
        ),
      ),
    ).toBeInTheDocument()
  })

  it('tells a never-run backup from a stale one, and flags an almost-full disk', async () => {
    fetchPlatformSystemHealth.mockResolvedValue({
      status: 'degraded',
      version: '0.1.0',
      serverTime: '2026-07-18T10:00:00.000Z',
      backupMaxAgeSeconds: 172800,
      components: [
        { name: 'database', state: 'up', latencyMs: 2 },
        { name: 'storage', state: 'disabled' },
        // A `down` backup with NO ageSeconds means "never completed".
        { name: 'backup', state: 'down' },
        { name: 'disk', state: 'down', freeBytes: 1_000_000_000, totalBytes: 50_000_000_000 },
      ],
    } satisfies SystemHealthResponse)
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.backupNever)).toBeInTheDocument())
    expect(screen.getByText(S.systemHealth.backupNeverHint)).toBeInTheDocument()
    expect(screen.getByText(S.systemHealth.diskLow)).toBeInTheDocument()
  })

  it('shows an overdue (stale) backup with its age', async () => {
    fetchPlatformSystemHealth.mockResolvedValue({
      status: 'degraded',
      version: '0.1.0',
      serverTime: '2026-07-18T10:00:00.000Z',
      backupMaxAgeSeconds: 172800,
      components: [
        { name: 'database', state: 'up', latencyMs: 2 },
        // A `down` backup WITH an age means "stale", not "never".
        { name: 'backup', state: 'down', ageSeconds: 6 * 24 * 3600 },
      ],
    } satisfies SystemHealthResponse)
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.backupStale)).toBeInTheDocument())
    expect(
      screen.getByText(
        S.systemHealth.backupAgeWithThreshold(
          S.systemHealth.relativeDays(6),
          S.systemHealth.relativeDays(2),
        ),
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(S.systemHealth.backupNeverHint)).not.toBeInTheDocument()
  })

  it('renders a failed read AS a failure, never as "all good"', async () => {
    fetchPlatformSystemHealth.mockRejectedValue(new Error('network'))
    render(<PlatformHealthTab />)

    await waitFor(() => expect(screen.getByText(S.systemHealth.loadError)).toBeInTheDocument())
    // The reassuring "all operational" badge must NOT appear on a failed load.
    expect(screen.queryByText(S.systemHealth.overallOk)).not.toBeInTheDocument()
  })
})
