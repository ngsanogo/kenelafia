import type pg from 'pg'

/**
 * Server-issued Hybrid Logical Clock.
 *
 * WHY the server needs its own HLC: the field-aware merge can APPLY a change without advancing the
 * entity watermark (a fresh field on a row another field already bumped — merge.ts). Every pull
 * cursor is `updated_at_hlc > $cursor`, so peers past that watermark never re-fetch the applied
 * edit. {@link ServerHlcClock} re-stamps such a row with a monotonic HLC strictly ABOVE the stored
 * watermark, restoring the invariant "an applied merge always moves the row's updated_at_hlc".
 *
 * The grammar is the client's (`packages/core/src/hlc.ts` `hlcToString`): `millis(15):counter(5):
 * deviceId`, FIXED widths so lexicographic order equals causal order. It is REIMPLEMENTED here, not
 * imported, for the same reason `merge.ts` reimplements the skew bound: `core` is a source-only
 * package the compiled server does not consume. `serverHlc.test.ts` pins the format against a hand
 * spelled string so the two encodings cannot silently drift.
 */

const MILLIS_DIGITS = 15
const COUNTER_DIGITS = 5
const COUNTER_MAX = 10 ** COUNTER_DIGITS - 1 // 99 999
const MILLIS_MAX = 10 ** MILLIS_DIGITS - 1

/**
 * Reserved device-id segment for a server-issued stamp. It must be DISTINCT from any client device
 * id (which are UUID v4) so a server HLC can never equal one a workstation produces; `receiveHlc`
 * already makes the (millis, counter) pair strictly greater than the stamp it advances past, so the
 * device segment is never actually needed to break a tie — it only guarantees disjointness.
 */
export const SERVER_HLC_DEVICE_ID = 'server'

export interface ServerHlcState {
  millis: number
  counter: number
}

/** The one method the apply path needs — lets a test substitute a deterministic stub. */
export interface ServerHlcIssuer {
  issueAbove(against: string, nowMillis: number): Promise<string>
}

/** Overflow the counter into physical time instead of widening the string (mirrors core `carry`). */
function carry(millis: number, counter: number): ServerHlcState {
  if (counter <= COUNTER_MAX) return { millis, counter }
  return { millis: millis + 1, counter: 0 }
}

/** Parse `"millis:counter:deviceId"`; tolerant (`null` on a shape it cannot use), like core. */
export function parseHlc(value: string): ServerHlcState | null {
  const [millis, counter] = value.split(':')
  const m = Number(millis)
  const c = Number(counter)
  if (!Number.isInteger(m) || !Number.isInteger(c)) return null
  if (m < 0 || m > MILLIS_MAX || c < 0 || c > COUNTER_MAX) return null
  return { millis: m, counter: c }
}

/** Serialize to the fixed-width sortable form; throws on an out-of-bounds state (never corrupt sort). */
export function serializeHlc(state: ServerHlcState, deviceId: string = SERVER_HLC_DEVICE_ID): string {
  if (state.counter < 0 || state.counter > COUNTER_MAX) {
    throw new RangeError(`server HLC counter out of bounds (${state.counter} > ${COUNTER_MAX}).`)
  }
  if (state.millis < 0 || state.millis > MILLIS_MAX) {
    throw new RangeError(`server HLC millis out of bounds (${state.millis} > ${MILLIS_MAX}).`)
  }
  const millis = String(state.millis).padStart(MILLIS_DIGITS, '0')
  const counter = String(state.counter).padStart(COUNTER_DIGITS, '0')
  return `${millis}:${counter}:${deviceId}`
}

/**
 * Advance `prev` past BOTH itself and `against`, at wall time `nowMillis` — the standard HLC receive
 * (mirrors core `hlcReceive`). The result is strictly greater than `against` (equal millis → counter
 * incremented; higher millis → wins outright), so re-stamping a row with it always moves the
 * watermark forward.
 */
export function receiveHlc(
  prev: ServerHlcState,
  against: ServerHlcState,
  nowMillis: number,
): ServerHlcState {
  const millis = Math.max(prev.millis, against.millis, nowMillis)
  let counter: number
  if (millis === prev.millis && millis === against.millis) {
    counter = Math.max(prev.counter, against.counter) + 1
  } else if (millis === prev.millis) {
    counter = prev.counter + 1
  } else if (millis === against.millis) {
    counter = against.counter + 1
  } else {
    counter = 0
  }
  return carry(millis, counter)
}

/**
 * Per-site, per-transaction issuer of server HLCs.
 *
 * The state lives in `site_sync_state`. It is loaded — and LOCKED with `FOR UPDATE`
 * — LAZILY, on the first {@link issueAbove} only: a batch that never needs a bump never touches the
 * row, so the common push path keeps its concurrency (no per-site serialization). A batch that DOES
 * bump holds the row for its transaction, so two concurrent bumping batches for one site serialize
 * and can never mint the same stamp. Call {@link persist} once, inside the same transaction, after
 * the last issue.
 */
export class ServerHlcClock implements ServerHlcIssuer {
  private state: ServerHlcState | null = null
  private dirty = false

  constructor(
    private readonly client: pg.PoolClient,
    private readonly siteId: string,
  ) {}

  private async ensureLoaded(): Promise<void> {
    if (this.state) return
    // Create the row if a push arrives before any other writer made one, then lock it: the FOR
    // UPDATE both serializes concurrent bumps and guarantees `persist`'s UPDATE hits a live row
    // (a no-op UPDATE would silently drop the advanced clock and let the next batch re-issue it).
    await this.client.query(
      'INSERT INTO site_sync_state (site_id) VALUES ($1) ON CONFLICT (site_id) DO NOTHING',
      [this.siteId],
    )
    const { rows } = await this.client.query<{ millis: string; counter: string }>(
      `SELECT server_hlc_millis::text AS millis, server_hlc_counter::text AS counter
         FROM site_sync_state WHERE site_id = $1 FOR UPDATE`,
      [this.siteId],
    )
    const row = rows[0]
    this.state = row
      ? { millis: Number(row.millis), counter: Number(row.counter) }
      : { millis: 0, counter: 0 }
  }

  /**
   * Issue a server HLC strictly greater than `against` (a stored entity watermark), advancing and
   * persisting-in-memory the per-site clock. Serialized per site by the `FOR UPDATE` lock.
   */
  async issueAbove(against: string, nowMillis: number): Promise<string> {
    await this.ensureLoaded()
    const target = parseHlc(against) ?? { millis: 0, counter: 0 }
    this.state = receiveHlc(this.state!, target, nowMillis)
    this.dirty = true
    return serializeHlc(this.state)
  }

  /** Write the advanced clock back, once, in the caller's transaction. No-op if nothing was issued. */
  async persist(): Promise<void> {
    if (!this.dirty || !this.state) return
    await this.client.query(
      `UPDATE site_sync_state
          SET server_hlc_millis = $2, server_hlc_counter = $3, updated_at = now()
        WHERE site_id = $1`,
      [this.siteId, this.state.millis, this.state.counter],
    )
  }
}
