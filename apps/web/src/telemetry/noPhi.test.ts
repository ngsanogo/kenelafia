// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { validateTelemetryPushRequest } from '@kenelafia/api-contract'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import {
  dismissRuntimeErrorNotice,
  installGlobalErrorHandlers,
  onRuntimeErrorNotice,
  type RuntimeErrorNotice,
} from '@/core/globalErrors'
import { reportEvent } from '@/core/observability'
import { pushTelemetry } from '@/sync/telemetryPush'
import { installTelemetry, readRecentFailures, uninstallTelemetry } from './install'
import { listTelemetry, resetTelemetryEpochCache } from './store'
import { resetTelemetrySessionGuard } from './session'

/** Pins that telemetry never stores or wires patient data — including PHI in the exception NAME. */

/** Synthetic patient (the health-data rules: never real data, even in tests). */
const PHI = {
  family: 'Traoré',
  given: 'Awa',
  readableId: 'CSK-26-00042',
  phone: '00 12 34 56',
  entityId: '3f2a1b9c-0d4e-4f6a-8b1c-2d3e4f5a6b7c',
}

/** An exception carrying patient data in BOTH its message and its name. */
class TraoreAwaNotFoundError extends Error {
  constructor() {
    super(`Patient ${PHI.family} ${PHI.given} (${PHI.readableId}, ${PHI.entityId}) introuvable`)
    this.name = 'TraoreAwaNotFoundError'
  }
}

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

beforeEach(async () => {
  resetTelemetryEpochCache()
  resetTelemetrySessionGuard()
  dbName = `test-telemetry-nophi-${dbCounter++}`
  db = openDb(dbName)
  await installTelemetry(db)
})
afterEach(async () => {
  uninstallTelemetry()
  vi.unstubAllGlobals()
  db.close()
  await Dexie.delete(dbName)
})

/** Everything the workstation has stored, as one string. Nothing is inspected selectively. */
async function everythingStored(): Promise<string> {
  const counters = await listTelemetry(db)
  const recent = await readRecentFailures(db)
  const sessions = await db.singletons.toArray()
  return JSON.stringify({ counters, recent, sessions })
}

/**
 * Poll until the fire-and-forget write landed. A fixed sleep + empty store makes "no PHI" false-green.
 */
async function until(what: string, ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000
  for (;;) {
    if (await ready()) return
    if (Date.now() > deadline) {
      throw new Error(`Telemetry: ${what} never arrived (15 s).`)
    }
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function settleFailures(n = 1): Promise<void> {
  await until(`${n} failure(s) in buffer`, async () => (await readRecentFailures(db)).length >= n)
}

async function settleCounters(n = 1): Promise<void> {
  await until(`${n} counter(s)`, async () => (await listTelemetry(db)).length >= n)
}

describe('telemetry never carries patient data', () => {
  it('keeps nothing identifying when an exception carries PHI in its message AND its name', async () => {
    const err = new TraoreAwaNotFoundError()
    reportEvent('error.boundary', { errorName: err.name, module: 'patients', role: 'Physician' })
    await settleFailures()

    const stored = await everythingStored()
    for (const token of Object.values(PHI)) {
      expect(stored, `"${token}" leaked into telemetry`).not.toContain(token)
    }
    expect(stored).not.toContain('Traore')
    expect(stored).not.toContain('introuvable')
  })

  it('keeps a rule only on the prescription alerts, which declare it', async () => {
    reportEvent('module.opened', { module: 'agenda', rule: 'allergy-class' })
    reportEvent('prescription.safety_blocked', { role: 'Physician', rule: 'allergy-class' })
    await settleCounters(2)
    const rows = await listTelemetry(db)
    expect(rows.find((r) => r.code === 'module.opened')?.rule).toBe('-')
    expect(rows.find((r) => r.code === 'prescription.safety_blocked')?.rule).toBe('allergy-class')
  })

  it('collapses the unknown name onto the catch-all rather than dropping the event', async () => {
    reportEvent('error.boundary', { errorName: 'TraoreAwaNotFoundError' })
    await settleFailures()
    const rows = await listTelemetry(db)
    const crash = rows.find((r) => r.code === 'error.boundary')
    expect(crash).toBeDefined()
    expect(crash?.errorName).toBe('Other')
  })

  it('keeps nothing identifying from an unhandled window error', async () => {
    installGlobalErrorHandlers()
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: `Cannot read properties of undefined (reading '${PHI.family}')`,
        error: new TraoreAwaNotFoundError(),
      }),
    )
    await settleFailures()

    const stored = await everythingStored()
    for (const token of Object.values(PHI)) {
      expect(stored, `"${token}" leaked via window.onerror`).not.toContain(token)
    }
  })

  it('keeps nothing identifying from an unhandled promise rejection', async () => {
    installGlobalErrorHandlers()
    // jsdom does not emit `unhandledrejection` on its own — dispatch the event the handler listens to.
    const ev = new Event('unhandledrejection') as Event & { reason: unknown }
    ev.reason = new TraoreAwaNotFoundError()
    window.dispatchEvent(ev)
    await settleFailures()

    const stored = await everythingStored()
    for (const token of Object.values(PHI)) {
      expect(stored, `"${token}" leaked via unhandledrejection`).not.toContain(token)
    }
  })

  /** UI notice path: bucketed name, never raw `err.name` (PHI-in-name case). */
  it('hands UI listeners a BUCKETED name, never the raw exception name', () => {
    installGlobalErrorHandlers()
    const seen: (RuntimeErrorNotice | null)[] = []
    const unsubscribe = onRuntimeErrorNotice((n) => seen.push(n))
    try {
      const ev = new Event('unhandledrejection') as Event & { reason: unknown }
      ev.reason = new TraoreAwaNotFoundError()
      window.dispatchEvent(ev)

      const notice = seen.at(-1)
      expect(notice?.code).toBe('error.rejection')
      expect(notice?.errorName).toBe('Other')
      expect(JSON.stringify(notice)).not.toContain(PHI.family)
    } finally {
      unsubscribe()
      dismissRuntimeErrorNotice()
    }
  })

  it('keeps the failure sequence, still with nothing identifying in it', async () => {
    reportEvent('sync.push_failed', { errorName: 'SyncHttpError' })
    reportEvent('error.boundary', { errorName: 'TraoreAwaNotFoundError', module: 'prescription' })
    await settleFailures(2)

    const recent = await readRecentFailures(db)
    expect(recent.map((r) => r.code)).toEqual(['sync.push_failed', 'error.boundary'])
    expect(JSON.stringify(recent)).not.toContain('Traore')
  })

  it('does not record module openings in the failure buffer', async () => {
    reportEvent('module.opened', { module: 'agenda', role: 'Physician' })
    await settleCounters()
    expect(await readRecentFailures(db)).toHaveLength(0)
  })
})

/** Composition: real crash → store → wire. Neighbour suites that start from clean hand-built events miss this. */
describe('telemetry carries no patient data onto the wire', () => {
  function captureWire(): unknown[] {
    const sent: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'))
        return Promise.resolve(new Response(JSON.stringify({ accepted: 1, skipped: 0 })))
      }),
    )
    return sent
  }

  it('sends the crash, and none of the patient data the exception carried', async () => {
    const sent = captureWire()

    installGlobalErrorHandlers()
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: `Cannot read properties of undefined (reading '${PHI.family}')`,
        error: new TraoreAwaNotFoundError(),
      }),
    )
    await settleFailures()

    expect(await pushTelemetry(db)).toBeGreaterThan(0)
    expect(sent).toHaveLength(1)
    const wire = JSON.stringify(sent[0])

    // Positive first: an empty batch satisfies every "does not contain" below.
    const body = sent[0] as { counters: { code: string; errorName: string }[] }
    const crash = body.counters.find((c) => c.code === 'error.unhandled')
    expect(crash, 'the crash never reached the wire').toBeDefined()
    expect(crash?.errorName).toBe('Other')

    for (const token of Object.values(PHI)) {
      expect(wire, `"${token}" left the workstation`).not.toContain(token)
    }
    expect(wire).not.toContain('Traore')
    expect(wire).not.toContain('introuvable')
  })

  it('emits a batch the receiver validator accepts, after a real crash', async () => {
    const sent = captureWire()

    installGlobalErrorHandlers()
    const ev = new Event('unhandledrejection') as Event & { reason: unknown }
    ev.reason = new TraoreAwaNotFoundError()
    window.dispatchEvent(ev)
    await settleFailures()

    await pushTelemetry(db)
    expect(sent).toHaveLength(1)

    // Empty batch validates too — pin content first.
    const body = sent[0] as { counters: { code: string; errorName: string }[] }
    const crash = body.counters.find((c) => c.code === 'error.rejection')
    expect(crash, 'the rejection never reached the wire').toBeDefined()
    expect(crash?.errorName).toBe('Other')

    const verdict = validateTelemetryPushRequest(sent[0])
    expect(verdict.ok, JSON.stringify(verdict)).toBe(true)
  })
})
