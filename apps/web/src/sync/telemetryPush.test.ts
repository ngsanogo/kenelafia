import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { validateTelemetryPushRequest } from '@kenelafia/api-contract'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'
import { recordTelemetry, resetTelemetryEpochCache } from '@/telemetry/store'
import { pushTelemetry, pushTelemetrySafely } from './telemetryPush'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
let sent: unknown[]

function okResponse(): Response {
  return new Response(JSON.stringify({ accepted: 1, skipped: 0 }), { status: 200 })
}

beforeEach(() => {
  resetTelemetryEpochCache()
  dbName = `test-telemetry-push-${dbCounter++}`
  db = openDb(dbName)
  sent = []
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'))
      return Promise.resolve(okResponse())
    }),
  )
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  db.close()
  await Dexie.delete(dbName)
})

const at = () => new Date().toISOString()

describe('pushTelemetry', () => {
  it('sends nothing when there is nothing to send', async () => {
    expect(await pushTelemetry(db)).toBe(0)
    expect(sent).toHaveLength(0)
  })

  /** Batch must pass the same validator the server runs. */
  it('builds a batch its own server-side validator accepts', async () => {
    await recordTelemetry(db, {
      code: 'error.boundary',
      errorName: 'TypeError',
      module: 'prescription',
      role: 'Physician',
      at: at(),
    })
    await recordTelemetry(db, { code: 'app.unclean_restart', duration: 'gte10s', at: at() })

    expect(await pushTelemetry(db)).toBe(2)
    const body = sent[0]
    const parsed = validateTelemetryPushRequest(body)
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true)
  })

  /** One bad role degrades to sentinel so the whole batch is not rejected. */
  it('degrades an unknown role to the sentinel rather than losing the batch', async () => {
    await recordTelemetry(db, { code: 'module.opened', module: 'agenda', role: 'Chef', at: at() })
    await pushTelemetry(db)
    const body = sent[0] as { counters: { role: string }[] }
    expect(body.counters[0].role).toBe('-')
    expect(validateTelemetryPushRequest(body).ok).toBe(true)
  })

  it('sends the rule of an alert, and the sentinel for a row stored before the rule existed', async () => {
    await recordTelemetry(db, {
      code: 'prescription.safety_blocked',
      role: 'Physician',
      rule: 'allergy-direct',
      at: at(),
    })
    // As an older version of the app stored it: no `rule` property at all.
    const [stored] = await db.telemetry.toArray()
    const { rule: _dropped, ...older } = { ...stored, key: 'older', code: 'module.opened' as const }
    await db.telemetry.put(older)

    await pushTelemetry(db)
    const body = sent[0] as { counters: { code: string; rule: string }[] }
    expect(body.counters.map((c) => [c.code, c.rule]).sort()).toEqual([
      ['module.opened', '-'],
      ['prescription.safety_blocked', 'allergy-direct'],
    ])
    expect(validateTelemetryPushRequest(body).ok).toBe(true)
  })

  it('sends no cursor and re-sends the same totals, so a replay is a no-op server-side', async () => {
    await recordTelemetry(db, { code: 'module.opened', module: 'agenda', at: at() })
    await pushTelemetry(db)
    await pushTelemetry(db)
    expect(sent).toHaveLength(2)
    expect(sent[0]).toEqual(sent[1])
  })

  it('raises when the server refuses', async () => {
    await recordTelemetry(db, { code: 'module.opened', module: 'agenda', at: at() })
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('nope', { status: 400 }))),
    )
    await expect(pushTelemetry(db)).rejects.toThrow(/telemetry_push_failed/)
  })
})

describe('pushTelemetrySafely', () => {
  /** Push failure must surface as a counter — unlike audit, an empty catch would hide it. */
  it('records its own failure as a counter instead of swallowing it', async () => {
    await recordTelemetry(db, { code: 'module.opened', module: 'agenda', at: at() })
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    )

    const events: TelemetryEvent[] = []
    const off = onTelemetryEvent((e) => events.push(e))
    try {
      expect(await pushTelemetrySafely(db)).toBe(0)
    } finally {
      off()
    }
    expect(events.filter((e) => e.code === 'telemetry.push_failed')).toHaveLength(1)
  })

  it('never throws, so it can never break the clinical sync it runs after', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    )
    await expect(pushTelemetrySafely(db)).resolves.toBe(0)
  })
})
