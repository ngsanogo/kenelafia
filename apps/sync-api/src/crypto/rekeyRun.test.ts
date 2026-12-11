/**
 * Orchestration oracle for the payload-rekey CLI, DB-free and network-free.
 *
 * `payloadRekey.test.ts` proves the per-site walk against a real PostgreSQL. What it cannot exercise
 * cheaply is the run-level contract an operator depends on: that the site listing goes through the
 * POOL (outside any tenant transaction), that per-site reports are summed correctly, and — the part
 * that decides whether the old secret may be retired — that a single unreadable row makes the whole
 * run exit non-zero.
 *
 * `./db.js` is mocked so `withTenant` opens no pooled connection: it just hands the injected
 * `rekeyOne` a throwaway client. `./payloadRekey.js` is mocked so the DEFAULT `rekeyOne` (the real
 * `rekeySite`, which needs a database) is a spy we can observe without touching PostgreSQL.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayloadKeyring } from './payloadCrypto.js'
import type { RekeyReport } from './payloadRekey.js'

// `withTenant` normally opens a real pooled, tenant-scoped connection. Here it just runs the
// callback with a throwaway client, so the orchestration is exercised with no database at all.
vi.mock('../db/db.js', () => ({
  withTenant: (_pool: unknown, _siteId: string, fn: (client: unknown) => unknown) => fn({}),
}))

// The default `rekeyOne` is the real `rekeySite`. Mocking it here lets a test prove the default
// parameter genuinely resolves to `rekeySite` — without invoking the DB-bound implementation.
// The account-plane walk (owner pool, `persons` …) is mocked for the same reason.
vi.mock('./payloadRekey.js', () => ({
  rekeySite: vi.fn(),
  rekeySiteIdentity: vi.fn(),
  rekeyAccountPlane: vi.fn(),
}))

import { rekeyAllSiteIdentities, rekeyAllSites, rekeyExitCode } from './rekeyRun.js'
import { rekeyAccountPlane, rekeySite, rekeySiteIdentity } from './payloadRekey.js'

const rekeySiteMock = vi.mocked(rekeySite)
const rekeyAccountPlaneMock = vi.mocked(rekeyAccountPlane)
const rekeySiteIdentityMock = vi.mocked(rekeySiteIdentity)

/** A full `RekeyReport` with the fields under test overridden. */
function report(overrides: Partial<RekeyReport>): RekeyReport {
  return { converted: 0, alreadyCurrent: 0, unreadable: 0, ...overrides }
}

/** A pool whose `SELECT id FROM sites` resolves to exactly these site ids, in this order. */
function fakePool(siteIds: string[]): { pool: import('pg').Pool; query: ReturnType<typeof vi.fn> } {
  const query = vi.fn(() => Promise.resolve({ rows: siteIds.map((id) => ({ id })) }))
  return { pool: { query } as unknown as import('pg').Pool, query }
}

// `log` reads `current.generation` and `previous.size`; nothing else of the keyring is touched here.
const keyring = {
  current: { generation: 2 },
  previous: new Map<number, string>(),
} as unknown as PayloadKeyring

beforeEach(() => {
  vi.clearAllMocks()
  rekeyAccountPlaneMock.mockResolvedValue({ converted: 0, alreadyCurrent: 0, unreadable: 0 })
})

describe('rekeyExitCode — the operator retire-the-old-secret contract', () => {
  it('returns 0 when no row was left unreadable', () => {
    expect(rekeyExitCode({ converted: 5, unreadable: 0 })).toBe(0)
  })

  it('returns 1 when a single row is unreadable, whatever converted says', () => {
    expect(rekeyExitCode({ converted: 0, unreadable: 1 })).toBe(1)
  })
})

describe('rekeyAllSites — run-level aggregation', () => {
  it('sums the converted count across every site and reports zero unreadable', async () => {
    const { pool } = fakePool(['s1', 's2'])
    // Typed so `mock.calls[i][2]` (the siteId argument) is a named tuple slot, not `never`.
    const rekeyOne = vi.fn<(client: unknown, keyring: unknown, siteId: string) => Promise<RekeyReport>>(
      () => Promise.resolve(report({ converted: 3 })),
    )

    const totals = await rekeyAllSites(pool, keyring, rekeyOne)

    // 3 + 3, and no unreadable rows: totals carries only converted + unreadable (no alreadyCurrent).
    expect(totals).toEqual({ converted: 6, unreadable: 0 })
    // Exactly one rekey per site, threading the keyring, with each site id in listing order.
    expect(rekeyOne).toHaveBeenCalledTimes(2)
    expect(rekeyOne).toHaveBeenNthCalledWith(1, expect.anything(), keyring, 's1')
    expect(rekeyOne).toHaveBeenNthCalledWith(2, expect.anything(), keyring, 's2')
    expect(rekeyOne.mock.calls.map((call) => call[2])).toEqual(['s1', 's2'])
  })

  it('lists sites through the pool exactly once, outside any tenant transaction', async () => {
    const { pool, query } = fakePool(['s1', 's2'])
    const rekeyOne = vi.fn(() => Promise.resolve(report({ converted: 1 })))

    await rekeyAllSites(pool, keyring, rekeyOne)

    // The listing is a single pool query with a stable, tenant-free statement (RLS would scope a
    // tenant connection to one facility and silently walk just that site).
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith('SELECT id FROM sites ORDER BY id')
  })

  it('propagates an unreadable row into the totals and drives the exit code to 1', async () => {
    const { pool } = fakePool(['s1', 's2'])
    const rekeyOne = vi
      .fn()
      .mockResolvedValueOnce(report({ converted: 1, unreadable: 2 }))
      .mockResolvedValueOnce(report({ converted: 4, unreadable: 0 }))

    const totals = await rekeyAllSites(pool, keyring, rekeyOne)

    expect(totals).toEqual({ converted: 5, unreadable: 2 })
    // A non-zero unreadable count means the rotation did NOT finish: exit 1, keep the old secret.
    expect(rekeyExitCode(totals)).toBe(1)
  })
})

describe('rekeyAllSites — default rekeyOne', () => {
  it('uses the real rekeySite for each site when rekeyOne is omitted', async () => {
    rekeySiteMock.mockResolvedValue(report({ converted: 7 }))
    const { pool } = fakePool(['s1', 's2'])

    // rekeyOne omitted: the default parameter must resolve to the imported rekeySite.
    const totals = await rekeyAllSites(pool, keyring)

    expect(rekeySiteMock).toHaveBeenCalledTimes(2)
    expect(rekeySiteMock.mock.calls.map((call) => call[2])).toEqual(['s1', 's2'])
    expect(totals).toEqual({ converted: 14, unreadable: 0 })
  })
})

describe('rekeyAllSites — the account plane', () => {
  it('walks it once per run, after the sites, and counts it in the exit code', async () => {
    rekeySiteMock.mockResolvedValue(report({ converted: 1 }))
    rekeyAccountPlaneMock.mockResolvedValue(report({ converted: 3, unreadable: 1 }))
    const { pool } = fakePool(['s1', 's2'])

    const totals = await rekeyAllSites(pool, keyring)

    expect(rekeyAccountPlaneMock).toHaveBeenCalledTimes(1)
    expect(rekeyAccountPlaneMock).toHaveBeenCalledWith(pool, keyring)
    expect(totals).toEqual({ converted: 5, unreadable: 1 })
    // An unreadable account secret blocks retiring the old key exactly like a clinical row.
    expect(rekeyExitCode(totals)).toBe(1)
  })
})

describe('rekeyAllSiteIdentities — the identity vault walk', () => {
  it('walks every site under its tenant with the identity keyring and sums the totals', async () => {
    rekeySiteIdentityMock
      .mockResolvedValueOnce(report({ converted: 2 }))
      .mockResolvedValueOnce(report({ converted: 1, unreadable: 1 }))
    const { pool, query } = fakePool(['s1', 's2'])

    const totals = await rekeyAllSiteIdentities(pool, keyring)

    expect(query).toHaveBeenCalledWith('SELECT id FROM sites ORDER BY id')
    expect(rekeySiteIdentityMock.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [keyring, 's1'],
      [keyring, 's2'],
    ])
    // The payload walks are not this function's: it never touches them.
    expect(rekeySiteMock).not.toHaveBeenCalled()
    expect(rekeyAccountPlaneMock).not.toHaveBeenCalled()
    expect(totals).toEqual({ converted: 3, unreadable: 1 })
    expect(rekeyExitCode(totals)).toBe(1)
  })
})
