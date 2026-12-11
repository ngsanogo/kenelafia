import { describe, expect, it } from 'vitest'
import type { StoredEntity } from '@kenelafia/api-contract'
import {
  parseHlc,
  serializeHlc,
  receiveHlc,
  SERVER_HLC_DEVICE_ID,
  type ServerHlcState,
  type ServerHlcIssuer,
} from './serverHlc.js'
import { advanceWatermarkIfStalled } from './apply.js'

/**
 * Server HLC math. Pure — no database. The format MUST match the client grammar
 * (`packages/core/src/hlc.ts`), so a hand-spelled literal pins it; drift there inverts causal order.
 */
describe('serverHlc — grammar and receive', () => {
  it('serializes to the fixed-width sortable grammar millis(15):counter(5):deviceId', () => {
    expect(serializeHlc({ millis: 123, counter: 7 })).toBe(
      `000000000000123:00007:${SERVER_HLC_DEVICE_ID}`,
    )
  })

  it('parse ∘ serialize round-trips the numeric state', () => {
    const s = serializeHlc({ millis: 1_700_000_000_000, counter: 42 })
    expect(parseHlc(s)).toEqual({ millis: 1_700_000_000_000, counter: 42 })
  })

  it('rejects a malformed stamp (tolerant parse → null)', () => {
    expect(parseHlc('not-an-hlc')).toBeNull()
    expect(parseHlc('')).toBeNull()
  })

  it('receive yields a stamp strictly greater than the one it advances past, even when now is behind', () => {
    const against = { millis: 1000, counter: 3 }
    const next = receiveHlc({ millis: 0, counter: 0 }, against, 500)
    expect(next.millis).toBe(1000)
    expect(next.counter).toBeGreaterThan(against.counter)
    // Lexicographic order (how merge.ts compares) agrees with the strict-greater guarantee.
    expect(serializeHlc(next) > serializeHlc(against)).toBe(true)
  })

  it('takes wall time when now is ahead of both inputs', () => {
    expect(receiveHlc({ millis: 10, counter: 9 }, { millis: 10, counter: 2 }, 2000)).toEqual({
      millis: 2000,
      counter: 0,
    })
  })

  it('is strictly monotonic across repeated issuance against the same watermark (no duplicate stamps)', () => {
    let clock: ServerHlcState = { millis: 0, counter: 0 }
    const stamps: string[] = []
    for (let i = 0; i < 5; i++) {
      clock = receiveHlc(clock, { millis: 1000, counter: 0 }, 1000)
      stamps.push(serializeHlc(clock))
    }
    expect(stamps).toEqual([...stamps].sort()) // lexicographically increasing
    expect(new Set(stamps).size).toBe(stamps.length) // all distinct
  })
})

/**
 * The apply-path decision: re-stamp ONLY an applied merge whose watermark did not move, and touch
 * both the row watermark and the payload's own `updatedAtHlc` so they stay consistent.
 */
describe('advanceWatermarkIfStalled', () => {
  const stubIssuer: ServerHlcIssuer = {
    issueAbove: (against) => Promise.resolve(`SERVER>${against}`),
  }
  const stored = (hlc: string): StoredEntity => ({
    payload: { id: 'p1', updatedAtHlc: hlc } as never,
    updatedAtHlc: hlc,
    version: 1,
  })

  it('re-stamps the row AND the payload watermark when the merge did not advance it', async () => {
    const out = await advanceWatermarkIfStalled(stubIssuer, stored('H3'), stored('H3'), 0)
    expect(out.updatedAtHlc).toBe('SERVER>H3')
    expect(out.payload.updatedAtHlc).toBe('SERVER>H3')
  })

  it('leaves an advanced merge untouched and never calls the issuer', async () => {
    let called = false
    const spy: ServerHlcIssuer = {
      issueAbove: (against) => {
        called = true
        return Promise.resolve(`SERVER>${against}`)
      },
    }
    const out = await advanceWatermarkIfStalled(spy, stored('H3'), stored('H9'), 0)
    expect(out.updatedAtHlc).toBe('H9')
    expect(called).toBe(false)
  })

  it('leaves a create (no existing row) untouched', async () => {
    const out = await advanceWatermarkIfStalled(stubIssuer, null, stored('H1'), 0)
    expect(out.updatedAtHlc).toBe('H1')
  })
})
