import { describe, expect, it } from 'vitest'
import { runDurabilitySuite } from './durability'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'

/**
 * Runs sealed (session open) and cleartext (no vault yet). Sealed is harder: entity seals inside
 * the Dexie `rw` tx while the change-log patch seals after — awaiting Web Crypto inside the tx
 * would auto-commit and break journal atomicity.
 */

async function sessionKey(): Promise<SessionKeyProvider> {
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  return kp
}

describe.each([
  { mode: 'sealed (nominal: session open)', keyed: true },
  { mode: 'cleartext (migration window: no vault yet)', keyed: false },
])('Durability bench (crash test) — $mode', ({ mode, keyed }) => {
  it('validates every durability invariant against an isolated database', async () => {
    const report = await runDurabilitySuite({
      dbName: `durability-vitest-${keyed ? 'sealed' : 'clear'}`,
      batch: 25,
      fuzzOps: 80,
      seed: 12345,
      keyProvider: keyed ? await sessionKey() : undefined,
    })
    for (const check of report.checks) {
      expect(check.passed, `[${mode}] ${check.name} — ${check.detail}`).toBe(true)
    }
    expect(report.allPassed).toBe(true)
    expect(report.stats.created).toBe(25)
    expect(report.stats.changeLogEntries).toBeGreaterThan(25)
  })

  it('is deterministic for a given seed (the operation traffic, not the wall clock)', async () => {
    const opts = { seed: 7, batch: 10, fuzzOps: 20 }
    const a = await runDurabilitySuite({
      ...opts,
      dbName: `durability-det-a-${keyed ? 'sealed' : 'clear'}`,
      keyProvider: keyed ? await sessionKey() : undefined,
    })
    const b = await runDurabilitySuite({
      ...opts,
      dbName: `durability-det-b-${keyed ? 'sealed' : 'clear'}`,
      keyProvider: keyed ? await sessionKey() : undefined,
    })
    // finalHlc carries wall-clock millis → deliberately variable from one run to the next.
    const { finalHlc: _a, ...aCounts } = a.stats
    const { finalHlc: _b, ...bCounts } = b.stats
    expect(aCounts).toEqual(bCounts)
  })
})

describe('Durability bench — the bench states which world it ran in', () => {
  /** Pins that the bench reports sealed vs cleartext (check 7); a silent key loss would still pass. */
  it('a keyed run reports encryption at rest as ACTIVE', async () => {
    const report = await runDurabilitySuite({
      dbName: 'durability-mode-sealed',
      batch: 3,
      fuzzOps: 0,
      keyProvider: await sessionKey(),
    })
    const mode = report.checks.find((c) => c.name.startsWith('Encryption at rest ACTIVE'))
    expect(mode, 'the sealed run must report the sealed verdict').toBeDefined()
    expect(mode?.passed, mode?.detail).toBe(true)
    expect(report.allPassed).toBe(true)
  })

  it('an unkeyed run says so instead of pretending', async () => {
    const report = await runDurabilitySuite({ dbName: 'durability-mode-clear', batch: 3, fuzzOps: 0 })
    const mode = report.checks.find((c) => c.name.startsWith('Workstation NOT encrypted'))
    expect(mode, 'the cleartext run must name itself as such').toBeDefined()
    expect(mode?.passed, mode?.detail).toBe(true)
    expect(report.allPassed).toBe(true)
  })
})
