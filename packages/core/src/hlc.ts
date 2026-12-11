/**
 * Hybrid Logical Clock (HLC).
 *
 * Sort/tie-break authority for multi-device sync. Combines a physical
 * time (readable, medico-legal value) and a logical counter guaranteeing
 * monotonicity and causal consistency EVEN if the RTC clock drifts or restarts on a
 * wrong date after a power outage (cheap hardware). Scalar → fits
 * in a FHIR meta.versionId / ETag.
 *
 * The conflict-resolution policy that consumes these timestamps is field-wise LWW in
 * `packages/api-contract/src/merge.ts`, applied server-side by `apps/sync-api/src/sync/apply.ts`;
 * `merge.test.ts` pins multi-device convergence.
 */
import { HLC_NODE_PATTERN } from '@kenelafia/api-contract'

export interface HlcState {
  lastMillis: number
  counter: number
}

export const HLC_ZERO: HlcState = { lastMillis: 0, counter: 0 }

// FIXED widths of the sortable serialization. hlcToString's lexicographic monotonicity
// REQUIRES that millis and counter fit within these widths — otherwise causal order inverts.
const MILLIS_DIGITS = 15 // covers the wall-clock ms up to year ~33 000
const COUNTER_DIGITS = 5
const COUNTER_MAX = 10 ** COUNTER_DIGITS - 1 // 99 999
const MILLIS_MAX = 10 ** MILLIS_DIGITS - 1

/** One or more decimal digits, and nothing else — the only spelling `hlcToString` emits. */
const DIGITS_ONLY = /^[0-9]+$/

/**
 * How far AHEAD of local wall time a REMOTE HLC may sit before it is refused.
 *
 * Mirrors `TELEMETRY_MAX_FUTURE_DAYS` (apps/sync-api/src/runtime/telemetry.ts) — same hardware reality,
 * same answer: the past window is generous, the future window only has to absorb a timezone offset
 * and a little skew.
 */
export const HLC_MAX_FUTURE_SKEW_MS = 2 * 24 * 60 * 60 * 1000

/**
 * Is a remote HLC plausible against the LOCAL wall clock? `hlcReceive` must only ever see one that
 * is: `MILLIS_DIGITS` admits stamps up to the year ~33 000, and a workstation whose RTC restarts on
 * a wrong FUTURE date would otherwise hand that clock to every peer that pulls from it. The merged
 * state is persisted, so the poisoned device would emit far-future stamps forever and win every
 * LWW race.
 *
 * Refusing, not clamping: a clamped stamp would claim an instant it does not describe. A skipped
 * row is recoverable (the next pull sees it again); a poisoned clock is not.
 */
export function isPlausibleRemoteHlc(remote: HlcState, nowMillis: number): boolean {
  return remote.lastMillis <= nowMillis + HLC_MAX_FUTURE_SKEW_MS
}

/**
 * Carries a counter that overflows into physical time (instead of widening the string).
 * Preserves strict monotonicity AND bounds the counter → lexicographic order stays reliable
 * even if an RTC stuck on a wrong date forces millions of writes at the same millis.
 */
function carry(lastMillis: number, counter: number): HlcState {
  if (counter <= COUNTER_MAX) return { lastMillis, counter }
  return { lastMillis: lastMillis + 1, counter: 0 }
}

/** Emits the next local HLC (write event). */
export function hlcSend(prev: HlcState, wallMillis: number): HlcState {
  if (wallMillis > prev.lastMillis) return { lastMillis: wallMillis, counter: 0 }
  // clock behind or equal → advance the logical counter (monotonicity guaranteed),
  // with carry into the millis if the counter saturates (bounds the serialization width).
  return carry(prev.lastMillis, prev.counter + 1)
}

/**
 * Merges a remote HLC (called by the pull path, `sync/pull.ts`, on every plausible row).
 *
 * This is what makes the clock hybrid: without it the physical component is only `Date.now()`, so
 * a workstation whose RTC lags by two hours would stamp systematically lower HLCs and silently lose
 * every field race to its peers — wall-clock LWW, the design the HLC exists to avoid.
 */
export function hlcReceive(prev: HlcState, remote: HlcState, wallMillis: number): HlcState {
  const lastMillis = Math.max(prev.lastMillis, remote.lastMillis, wallMillis)
  let counter: number
  if (lastMillis === prev.lastMillis && lastMillis === remote.lastMillis) {
    counter = Math.max(prev.counter, remote.counter) + 1
  } else if (lastMillis === prev.lastMillis) {
    counter = prev.counter + 1
  } else if (lastMillis === remote.lastMillis) {
    counter = remote.counter + 1
  } else {
    counter = 0
  }
  return carry(lastMillis, counter)
}

/**
 * Lexicographically sortable string: millis(15) : counter(5) : deviceId — the grammar the contract
 * checks at every door (`isWellFormedHlc` in `@kenelafia/api-contract`). A device id outside
 * `HLC_NODE_PATTERN` (a `:` above all) is refused here: the server would park the stamp at push, and
 * a stamp that cannot travel must not be written locally either.
 */
export function hlcToString(state: HlcState, deviceId: string): string {
  if (!HLC_NODE_PATTERN.test(deviceId)) {
    throw new RangeError('HLC device id outside the wire grammar (letters, digits, "-", "_").')
  }
  // Guard: if the width invariant is violated, throw rather than silently corrupt the sort order.
  if (state.counter < 0 || state.counter > COUNTER_MAX) {
    throw new RangeError(`HLC counter out of bounds (${state.counter} > ${COUNTER_MAX}).`)
  }
  if (state.lastMillis < 0 || state.lastMillis > MILLIS_MAX) {
    throw new RangeError(`HLC millis out of bounds (${state.lastMillis} > ${MILLIS_MAX}).`)
  }
  const millis = String(state.lastMillis).padStart(MILLIS_DIGITS, '0')
  const counter = String(state.counter).padStart(COUNTER_DIGITS, '0')
  return `${millis}:${counter}:${deviceId}`
}

/**
 * Parses `"millis:counter:deviceId"` back into a state. `null` if the shape is not usable.
 *
 * SSOT of the parsing: `backup.ts` already split this string by hand to advance the clock on
 * restore, and the pull path needed the same thing. Two hand-rolled parsers on the sync authority
 * is one too many — the second would have drifted.
 *
 * Deliberately TOLERANT about the FAILURE MODE (returns `null` rather than throwing): the input
 * comes off the wire, and a malformed HLC must never take down a whole pull page. The caller
 * simply skips it.
 *
 * Tolerant about the failure mode is NOT tolerant about what counts as a stamp: each component
 * must be a run of decimal digits, the only thing `hlcToString` ever emits. Handing a component to
 * `Number` directly would accept a whole vocabulary the grammar does not contain — `Number('1e3')`
 * is 1000, `Number('0x10')` is 16, `Number(' 5 ')` is 5, and `Number('')` is **0**, so `':7:dev'`
 * would parse as an ordinary zero-millis stamp. This parser is the SSOT the pull path
 * (`sync/pull.ts`) runs on values from another workstation, and must stay at least as strict as
 * the grammar `isWellFormedHlc` (`api-contract/merge.ts`) enforces on every other door, or the two
 * sides disagree about what a stamp means. (This parser reads the clock only, so it tolerates any
 * node; the validator is what refuses a malformed one.) The digit test also makes a separate
 * `Number.isInteger` / `< 0` check redundant: a run of digits is by construction a non-negative
 * integer, so only the upper bounds still need asserting.
 */
export function hlcFromString(value: string): HlcState | null {
  // Defaults rather than `?? ''` at each use: `split` yields `string | undefined` under
  // noUncheckedIndexedAccess, and an absent component must read as "not digits", never as `0`.
  const [millis = '', counter = ''] = value.split(':')
  if (!DIGITS_ONLY.test(millis) || !DIGITS_ONLY.test(counter)) return null
  const lastMillis = Number(millis)
  const parsedCounter = Number(counter)
  if (lastMillis > MILLIS_MAX || parsedCounter > COUNTER_MAX) return null
  return { lastMillis, counter: parsedCounter }
}
