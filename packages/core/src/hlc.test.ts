import { describe, expect, it } from 'vitest'
import {
  HLC_MAX_FUTURE_SKEW_MS,
  HLC_ZERO,
  hlcFromString,
  hlcReceive,
  hlcSend,
  hlcToString,
  isPlausibleRemoteHlc,
} from './hlc'
import {
  HLC_MAX_FUTURE_SKEW_MS as WIRE_HLC_MAX_FUTURE_SKEW_MS,
  isWellFormedHlc,
  validateSinceHlc,
} from '@kenelafia/api-contract'

describe('HLC', () => {
  it('advances physical time when the wall clock moves forward', () => {
    const s = hlcSend(HLC_ZERO, 1000)
    expect(s).toEqual({ lastMillis: 1000, counter: 0 })
  })

  it('increments the logical counter when the clock stalls (monotonicity guaranteed)', () => {
    const s1 = hlcSend(HLC_ZERO, 1000)
    const s2 = hlcSend(s1, 1000)
    const s3 = hlcSend(s2, 1000)
    expect(s2).toEqual({ lastMillis: 1000, counter: 1 })
    expect(s3).toEqual({ lastMillis: 1000, counter: 2 })
  })

  it('stays monotonic even if the clock GOES BACKWARD (RTC drifting after an outage)', () => {
    const s1 = hlcSend(HLC_ZERO, 5000)
    const s2 = hlcSend(s1, 3000) // clock went backward
    expect(s2.lastMillis).toBe(5000)
    expect(s2.counter).toBe(1)
    expect(hlcToString(s2, 'dev') > hlcToString(s1, 'dev')).toBe(true)
  })

  it('produces a lexicographically sortable string = causal order', () => {
    let s = HLC_ZERO
    const strings: string[] = []
    const walls = [10, 10, 10, 25, 25, 12, 30]
    for (const w of walls) {
      s = hlcSend(s, w)
      strings.push(hlcToString(s, 'devA'))
    }
    const sorted = [...strings].sort()
    expect(strings).toEqual(sorted)
  })

  it('merges a remote HLC (sync preparation) without breaking monotonicity', () => {
    const local = hlcSend(HLC_ZERO, 1000)
    const remote = { lastMillis: 1000, counter: 5 }
    const merged = hlcReceive(local, remote, 900)
    expect(merged.lastMillis).toBe(1000)
    expect(merged.counter).toBe(6)
  })

  it('carries the saturated counter into the millis (bounds the width → sort always reliable)', () => {
    // Clock stuck: the counter reaches the 99999 bound then MUST carry, never overflow.
    const saturated = { lastMillis: 5000, counter: 99_999 }
    const next = hlcSend(saturated, 5000) // same millis, counter full
    expect(next).toEqual({ lastMillis: 5001, counter: 0 })
    // strict monotonicity preserved at the carry boundary
    expect(hlcToString(next, 'd') > hlcToString(saturated, 'd')).toBe(true)
    // and hlcToString never produces a 6-digit counter
    expect(hlcToString(saturated, 'd').split(':')[1]).toHaveLength(5)
    expect(hlcToString(next, 'd').split(':')[1]).toHaveLength(5)
  })

  it('throws if an out-of-bounds HLC state would corrupt the sort order', () => {
    expect(() => hlcToString({ lastMillis: 0, counter: 100_000 }, 'd')).toThrow(/counter out of bounds/)
  })

  describe('remote HLC plausibility (poisoned-clock defence)', () => {
    const now = 1_700_000_000_000

    it('accepts a remote clock that is behind, level, or skewed within the tolerated window', () => {
      expect(isPlausibleRemoteHlc({ lastMillis: now - 86_400_000, counter: 0 }, now)).toBe(true)
      expect(isPlausibleRemoteHlc({ lastMillis: now, counter: 0 }, now)).toBe(true)
      expect(isPlausibleRemoteHlc({ lastMillis: now + HLC_MAX_FUTURE_SKEW_MS, counter: 0 }, now)).toBe(
        true,
      )
    })

    it('refuses a clock that restarted in the far future — the permanent-poisoning case', () => {
      // An RTC back from a power cut on a wrong date. Accepting this once is irreversible: the
      // merged state is persisted, so the device would emit far-future stamps forever and win
      // every LWW race against every peer.
      const wrongRtc = { lastMillis: 999_999_999_999_999, counter: 0 }
      expect(isPlausibleRemoteHlc(wrongRtc, now)).toBe(false)
    })

    it('refuses just past the window, so the bound is the bound and not a suggestion', () => {
      expect(
        isPlausibleRemoteHlc({ lastMillis: now + HLC_MAX_FUTURE_SKEW_MS + 1, counter: 0 }, now),
      ).toBe(false)
    })

    it('would let a far-future stamp win the merge if the guard were absent', () => {
      // Pins WHY the guard exists rather than restating what it returns: hlcReceive itself has no
      // upper bound, so without the predicate in front of it the poisoned value is simply adopted.
      const wrongRtc = { lastMillis: 999_999_999_999_999, counter: 0 }
      const merged = hlcReceive(HLC_ZERO, wrongRtc, now)
      expect(merged.lastMillis).toBe(wrongRtc.lastMillis)
      expect(isPlausibleRemoteHlc(wrongRtc, now)).toBe(false)
    })
  })

  /**
   * The three-way branch of `hlcReceive` — which side the counter is taken from. Each case below
   * pins one choice individually (the tie branch's `&&`, each `===`, `remote.counter + 1`), since
   * this function is the rule that decides which workstation's write is later.
   */
  describe('hlcReceive — which side the counter comes from', () => {
    it('takes MAX(local, remote) + 1 when both sides sit on the same millis', () => {
      expect(
        hlcReceive({ lastMillis: 1000, counter: 2 }, { lastMillis: 1000, counter: 7 }, 900),
      ).toEqual({ lastMillis: 1000, counter: 8 })
      // Symmetric: the bigger counter wins whichever side carries it.
      expect(
        hlcReceive({ lastMillis: 1000, counter: 7 }, { lastMillis: 1000, counter: 2 }, 900),
      ).toEqual({ lastMillis: 1000, counter: 8 })
    })

    it('continues the LOCAL counter when only the local clock is at the maximum', () => {
      // remote and wall are strictly behind — a peer whose RTC lags.
      expect(
        hlcReceive({ lastMillis: 1000, counter: 4 }, { lastMillis: 800, counter: 99 }, 700),
      ).toEqual({ lastMillis: 1000, counter: 5 })
    })

    it('continues the REMOTE counter when only the remote clock is at the maximum', () => {
      // Kills `remote.counter - 1`: the result must be 10, and 8 is the mutant's answer.
      expect(hlcReceive({ lastMillis: 800, counter: 4 }, { lastMillis: 1000, counter: 9 }, 700)).toEqual(
        { lastMillis: 1000, counter: 10 },
      )
    })

    it('restarts the counter at zero when the WALL clock is ahead of both', () => {
      expect(hlcReceive({ lastMillis: 800, counter: 4 }, { lastMillis: 900, counter: 9 }, 1000)).toEqual(
        { lastMillis: 1000, counter: 0 },
      )
    })

    it('carries into the millis when the merged counter saturates', () => {
      expect(
        hlcReceive({ lastMillis: 1000, counter: 99_999 }, { lastMillis: 1000, counter: 99_999 }, 900),
      ).toEqual({ lastMillis: 1001, counter: 0 })
    })
  })

  it('carries at the counter bound and NOT one step before it', () => {
    // The saturation boundary itself: `counter <= COUNTER_MAX` mutated to `<` survived, because no
    // test ever landed exactly ON the bound. 99_998 + 1 must stay put; 99_999 + 1 must carry.
    expect(hlcSend({ lastMillis: 5000, counter: 99_998 }, 5000)).toEqual({
      lastMillis: 5000,
      counter: 99_999,
    })
    expect(hlcSend({ lastMillis: 5000, counter: 99_999 }, 5000)).toEqual({
      lastMillis: 5001,
      counter: 0,
    })
  })

  /**
   * The width guard is the only thing standing between an out-of-range state and a silently wrong
   * sort order, so it is asserted on BOTH fields and on BOTH sides of each bound — the millis
   * branch had no test at all, and the message was never read.
   */
  describe('hlcToString — the width invariant, refused rather than truncated', () => {
    it('accepts the extreme values that still fit', () => {
      expect(hlcToString({ lastMillis: 0, counter: 0 }, 'd')).toBe('000000000000000:00000:d')
      expect(hlcToString({ lastMillis: 999_999_999_999_999, counter: 99_999 }, 'd')).toBe(
        '999999999999999:99999:d',
      )
    })

    it('refuses a counter outside its width, in both directions, and says which', () => {
      expect(() => hlcToString({ lastMillis: 0, counter: 100_000 }, 'd')).toThrow(/counter/)
      expect(() => hlcToString({ lastMillis: 0, counter: -1 }, 'd')).toThrow(/counter/)
    })

    it('refuses millis outside their width, in both directions, and says which', () => {
      expect(() => hlcToString({ lastMillis: 1_000_000_000_000_000, counter: 0 }, 'd')).toThrow(/millis/)
      expect(() => hlcToString({ lastMillis: -1, counter: 0 }, 'd')).toThrow(/millis/)
    })

    it('zero-pads both components to the fixed widths the sort depends on', () => {
      const [millis, counter] = hlcToString({ lastMillis: 42, counter: 7 }, 'dev').split(':')
      expect(millis).toBe('000000000000042')
      expect(counter).toBe('00007')
    })
  })

  /**
   * `hlcFromString` had NO test whatsoever — 31 uncovered mutants on the gauge, in the SSOT parser
   * the pull path runs on stamps written by another workstation. Its own header says it exists so
   * that two hand-rolled parsers cannot drift; nothing was checking the surviving one.
   */
  describe('hlcToString speaks the wire grammar', () => {
    it('emits only stamps every door of the sync accepts', () => {
      for (const node of ['2f9c1c2e-4b9b-4f7d-9a62-8d5f1b2c3d4e', 'server', 'dev-a']) {
        const stamp = hlcToString({ lastMillis: 1_700_000, counter: 3 }, node)
        expect(isWellFormedHlc(stamp), stamp).toBe(true)
        expect(validateSinceHlc(stamp)).toEqual({ ok: true, value: stamp })
      }
    })

    it('refuses a device id the server would refuse — a colon above all', () => {
      for (const node of ['d:a:b', 'dev|a', '', 'dev a']) {
        expect(() => hlcToString({ lastMillis: 1, counter: 0 }, node), node).toThrow(RangeError)
      }
    })
  })

  describe('hlcFromString', () => {
    it('round-trips everything hlcToString produces', () => {
      for (const state of [
        { lastMillis: 0, counter: 0 },
        { lastMillis: 42, counter: 7 },
        { lastMillis: 999_999_999_999_999, counter: 99_999 },
      ]) {
        expect(hlcFromString(hlcToString(state, 'device-a'))).toEqual(state)
      }
    })

    it('keeps only the clock — the device id is not part of the state', () => {
      expect(hlcFromString('000000001700000:00001:d-a')).toEqual({ lastMillis: 1_700_000, counter: 1 })
      // A device id containing colons is still fine: only the first two fields are read.
      expect(hlcFromString('000000001700000:00001:d:a:b')).toEqual({
        lastMillis: 1_700_000,
        counter: 1,
      })
    })

    it('returns null instead of throwing on anything malformed', () => {
      for (const bad of ['', 'nonsense', '1700000', '1700000:', ':', 'abc:def:d']) {
        expect(hlcFromString(bad), bad).toBeNull()
      }
    })

    it('refuses a spelling the grammar cannot produce, however happily Number would read it', () => {
      // Each of these parsed to a real timestamp before the digit test: 1000, 16, 5, and — the
      // worst one — 0 for the empty component, so `:7:dev` was read as an ordinary zero stamp.
      expect(hlcFromString('1e3:00000:d')).toBeNull()
      expect(hlcFromString('0x10:00000:d')).toBeNull()
      expect(hlcFromString(' 5 :00000:d')).toBeNull()
      expect(hlcFromString('+5:00000:d')).toBeNull()
      expect(hlcFromString('5.0:00000:d')).toBeNull()
      expect(hlcFromString(':00007:d')).toBeNull()
      expect(hlcFromString('000000001700000::d')).toBeNull()
      expect(hlcFromString('-1:00000:d')).toBeNull()
    })

    it('refuses a value past either width bound, and accepts the bound itself', () => {
      expect(hlcFromString('999999999999999:99999:d')).toEqual({
        lastMillis: 999_999_999_999_999,
        counter: 99_999,
      })
      expect(hlcFromString('1000000000000000:00000:d')).toBeNull()
      expect(hlcFromString('000000000000000:100000:d')).toBeNull()
    })

    it('is the inverse of hlcToString for a state the sort order depends on', () => {
      // The property that matters: parse ∘ serialise is the identity, so a stamp cannot mean one
      // thing on the wire and another after a round trip through the pull cursor.
      let s = HLC_ZERO
      for (const wall of [10, 10, 25, 12, 30]) {
        s = hlcSend(s, wall)
        expect(hlcFromString(hlcToString(s, 'devA'))).toEqual(s)
      }
    })
  })

  it('bounds the future window at exactly two days', () => {
    // A constant nothing asserts is a constant any refactor can silently rewrite; the value is the
    // contract shared with TELEMETRY_MAX_FUTURE_DAYS on the server.
    expect(HLC_MAX_FUTURE_SKEW_MS).toBe(2 * 24 * 60 * 60 * 1000)
    expect(WIRE_HLC_MAX_FUTURE_SKEW_MS).toBe(HLC_MAX_FUTURE_SKEW_MS)
  })
})
