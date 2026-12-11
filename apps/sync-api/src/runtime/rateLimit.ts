/**
 * In-process sliding-window rate limiter for unauthenticated / sensitive routes.
 *
 * Not a substitute for Traefik/edge limits on a multi-replica fleet — one Node process keeps its
 * own counters. Good enough for the single-server / single-sync-api deployment model, and
 * fail-closed: when a bucket is exceeded we refuse (429), we never silently let traffic through.
 *
 * The bucket map is HARD-BOUNDED (`DEFAULT_MAX_KEYS`): pruning only expired entries is not enough,
 * since a flood of distinct keys inside one window produces none.
 */

export interface RateLimitOptions {
  /** Max requests per window for one key. */
  limit: number
  /** Window length in milliseconds. */
  windowMs: number
  /** Hard ceiling on distinct keys held at once. Defaults to `DEFAULT_MAX_KEYS`. */
  maxKeys?: number
}

/**
 * Default ceiling on distinct keys. A bucket is two numbers plus its key, so 10 000 of them is a
 * couple of megabytes — small enough never to matter, small enough that a key-cardinality flood
 * cannot turn this map into the process's memory profile.
 *
 * The number is not a limit on legitimate traffic: a facility has tens of workstations behind one
 * NAT address, and the per-device sync limiter is keyed by device. 10 000 distinct keys inside one
 * 60 s window is already an attack pattern, not a clinic.
 */
export const DEFAULT_MAX_KEYS = 10_000

interface Bucket {
  count: number
  resetAt: number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSec: number
}

export function createRateLimiter(opts: RateLimitOptions) {
  const maxKeys = opts.maxKeys ?? DEFAULT_MAX_KEYS
  const buckets = new Map<string, Bucket>()
  /** Next timestamp at which a full expiry pass is worth its O(n). See `take`. */
  let nextSweepAt = 0

  /** Drop every bucket whose window has closed. */
  function sweepExpired(now: number): void {
    for (const [key, b] of buckets) {
      if (b.resetAt <= now) buckets.delete(key)
    }
  }

  /**
   * Enforce the hard ceiling by dropping the LEAST-RECENTLY-USED keys.
   *
   * WHY LRU AND NOT INSERTION ORDER. Evicting a live bucket resets that key's counter, so the
   * choice of victim decides whether the ceiling is a safety valve or a bypass. A `Map` iterates
   * in insertion order and `Map.set` on an EXISTING key keeps its original position — so a
   * plain FIFO would evict precisely the key that has been hammering the endpoint since the
   * window opened, handing an attacker a free counter reset by flooding distinct keys. `take`
   * therefore re-inserts on every hit (delete + set), which makes iteration order true LRU: the
   * victims are the keys nobody has touched, and the flooder is always the last to go.
   *
   * Evicting an idle key is safe: it only forgives requests already long past, and Traefik's edge
   * limit (100 req/s) sits underneath this one regardless.
   */
  function evictToCeiling(): void {
    while (buckets.size > maxKeys) {
      const lru = buckets.keys().next()
      if (lru.done === true) return
      buckets.delete(lru.value)
    }
  }

  return {
    take(key: string, now = Date.now()): RateLimitResult {
      // Reclaim expired buckets at most once per window instead of on every call: the sweep is
      // O(n) and, under the flood this ceiling exists for, running it per request would cost more
      // than the memory it saves. The ceiling below is what BOUNDS the map; the sweep only keeps
      // the steady state small.
      if (now >= nextSweepAt) {
        sweepExpired(now)
        nextSweepAt = now + opts.windowMs
      }
      const current = buckets.get(key)
      if (!current || current.resetAt <= now) {
        buckets.delete(key)
        buckets.set(key, { count: 1, resetAt: now + opts.windowMs })
        evictToCeiling()
        return { allowed: true, remaining: opts.limit - 1, retryAfterSec: 0 }
      }
      // Refresh recency — see `evictToCeiling` for why this re-insert is load-bearing.
      buckets.delete(key)
      buckets.set(key, current)
      if (current.count >= opts.limit) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
        }
      }
      current.count += 1
      return {
        allowed: true,
        remaining: Math.max(0, opts.limit - current.count),
        retryAfterSec: 0,
      }
    },
    /** Test helper — clears all buckets. */
    reset(): void {
      buckets.clear()
      nextSweepAt = 0
    },
    /** Distinct keys currently held. Exposed so a test can assert the ceiling actually binds. */
    size(): number {
      return buckets.size
    },
  }
}

/** Shared limiters for enroll + facility/platform login (per client IP). */
export const enrollRateLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 })
export const loginRateLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 })
/**
 * Installation-key join — same order of magnitude as enroll. Unlimited probing of
 * `POST /facility/join` would otherwise let an attacker brute-force installation keys.
 */
export const joinRateLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 })

/**
 * Public patient booking (`/api/v1/book`). Keyed by IP because the caller has no
 * device. The POST budget is tighter: each accepted call stores a patient's name and phone.
 */
export const bookingReadRateLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 })
export const bookingWriteRateLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 })

/**
 * A prospect's demo request from the professional page (`POST /api/v1/leads`). Keyed by
 * IP like booking; tighter, because a clinic asks once and every accepted call stores a row.
 */
export const leadRateLimiter = createRateLimiter({ limit: 5, windowMs: 60_000 })

/**
 * One-account door (`/api/v1/ecosystem`). Keyed by IP: the caller has no device yet.
 * Register and grant are the writes that create an identity or open a chart, so they are tighter
 * than reading one's own record.
 */
export const ecosystemLoginRateLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 })
export const ecosystemWriteRateLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 })
export const ecosystemReadRateLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 })

/**
 * Authenticated `/api/v1/sync/*` traffic (push, pull, audit, telemetry, review, status,
 * attachments), keyed by DEVICE — not IP.
 *
 * WHY PER-DEVICE. These routes carry the device bearer token, so the identity that matters for a
 * stolen-token flood is the device. A facility's workstations share one public IP (NAT), so an IP
 * cap would throttle a whole facility on one busy machine; and Traefik already caps per IP at the
 * edge (the `kenelafia-api-ratelimit` label in `docker-compose.yml`). This is the per-identity layer the edge cannot
 * provide.
 *
 * WHY THESE NUMBERS. A legitimate sync cycle is tens of requests (up to 20 push batches of 50 plus
 * a handful of pull/status/audit calls), spaced by the engine's interval; 600/min per device leaves
 * generous headroom for back-to-back catch-up cycles after an outage while bounding a stolen token
 * to ~10 req/s — well under Traefik's 100 req/s and far below resource exhaustion. A workstation
 * draining a very large backlog that does hit the cap receives a 429 with `Retry-After`, which the
 * client already treats as a soft failure and retries next cycle (see `apps/web/src/sync/push.ts`),
 * so the limit paces a huge first sync rather than failing it. Sized as a hardcoded constant like
 * `SYNC_LIMITS` and the enroll/login limiters above; raise it here and redeploy if a deployment's
 * real workstation count needs more (single-server model).
 */
export const authedSyncRateLimiter = createRateLimiter({ limit: 600, windowMs: 60_000 })

/**
 * Warehouse data feed (`/api/v1/data`) — same order of magnitude as the workstation
 * sync budget above, and declared BESIDE it on purpose: a future re-tuning of one must see the
 * other. `/summary` gets its own far smaller budget: it runs a full per-kind aggregate over the
 * site's entities, an ETL needs it once per run, and 600/min of table scans from one leaked ETL
 * token would compete with clinician sync on a low-end self-hosted server.
 */
export const dataFeedRateLimiter = createRateLimiter({ limit: 600, windowMs: 60_000 })
export const dataSummaryRateLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 })

/**
 * A tighter per-device cap on `POST /sync/push` specifically — the one authenticated route that
 * decrypts, field-merges and writes under RLS, so the most expensive to flood. 120/min is ~6 full
 * 20-batch push cycles per minute per device: ample for legitimate sync, a hard stop for a flood.
 * Counts in addition to `authedSyncRateLimiter`, so push is bounded by whichever binds first.
 */
export const syncPushRateLimiter = createRateLimiter({ limit: 120, windowMs: 60_000 })

/**
 * Client IP for rate-limit keys.
 *
 * Traefik counts by the real TCP peer and appends that address as the last
 * `X-Forwarded-For` hop. `X-Real-IP` is not rewritten by this stack, so a client
 * can set it and pick a fresh limiter bucket. It is ignored.
 *
 * The leftmost XFF hop is also client-controlled. Only the last hop — the one
 * the edge appended — is used. With no forwarded header the caller shares
 * `fallback` (`unknown`): one bucket, fail-closed under load, not open.
 */
export function clientIpFromRequest(headers: Headers, fallback = 'unknown'): string {
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const hops = forwarded
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
    const last = hops[hops.length - 1]
    if (last) return last
  }
  return fallback
}
