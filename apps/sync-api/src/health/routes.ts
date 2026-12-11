/**
 * Public health/liveness surface: `/api/v1/health`, `/api/v1/live`, `/api/v1/ready` and the
 * token-guarded Prometheus `/metrics`. Moved verbatim out of `app.ts` into a foldered concern
 * (the `facility/` pattern); `createApp` still registers these routes first, in the same order.
 * Probe logic stays in `./probes.js` and rendering in `./metrics.js` — this file is only the
 * HTTP skin.
 */
import type { Hono } from 'hono'
import type pg from 'pg'
import type { HealthResponse } from '@kenelafia/api-contract'
import { timingSafeEqual } from 'node:crypto'
import { resolveMetricsBoot } from '../runtime/runtimeConfig.js'
import { collectSystemHealth } from './probes.js'
import { PROMETHEUS_CONTENT_TYPE, renderPrometheus } from './metrics.js'
import { listBackgroundJobs } from '../jobs/backgroundJobs.js'
import { systemHealthSnapshot } from './snapshot.js'

/**
 * Constant-time bearer check for `/metrics`. Network isolation remains necessary but is never
 * sufficient on its own.
 */
function metricsAuthorized(authorization: string | undefined, token: string): boolean {
  const prefix = 'Bearer '
  if (!authorization?.startsWith(prefix)) return false
  const provided = Buffer.from(authorization.slice(prefix.length))
  const expected = Buffer.from(token)
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

export function registerHealthRoutes(app: Hono, pool: pg.Pool): void {
  // Resolved once, with the app: enabled without a valid token refuses to build it, so no request
  // can ever meet a half-configured `/metrics`.
  const metrics = resolveMetricsBoot()

  /**
   * Liveness AND honesty, and they are not the same thing.
   *
   * The HTTP code is liveness, and nothing else: this endpoint is the container healthcheck
   * (`docker-compose.yml` exits non-zero on `!r.ok`). It stays 200 while the process can serve and
   * 503 only when the database is unreachable — a failed backup or a full disk must not restart a
   * perfectly working API.
   *
   * The JSON status is the truth: this is the endpoint an operator points their external probe at,
   * so it also folds in `probeBackup` and `probeDisk` — computed anyway for the authenticated admin
   * screen nobody watches at 02:00 — rather than leaving an outsider's only monitor blind to them.
   *
   * Still no detail in the body: `degraded` says "come and look", it does not tell an
   * unauthenticated caller which component is down or how full the disk is. That stays behind
   * the operator session on `/platform/system-health`.
   *
   * And no build identifier: that would let an anonymous caller map published CVEs straight onto
   * the deployed binary. It is answerable instead on the authenticated surfaces that carry it
   * (`/platform/system-health` and the `/metrics` `kenelafia_build_info` gauge). `systemHealth.test.ts` holds
   * the line by scanning the whole response body rather than one named field, so a version re-added
   * under any other key would still be caught.
   */
  app.get('/api/v1/health', async (c) => {
    const snapshot = await systemHealthSnapshot(pool)
    const dbUp = snapshot.components.find((k) => k.name === 'database')?.state === 'up'
    const body: HealthResponse = {
      status: snapshot.status === 'ok' && dbUp ? 'ok' : 'degraded',
      db: dbUp ? 'up' : 'down',
    }
    return c.json(body, dbUp ? 200 : 503)
  })

  /**
   * Pure process liveness — no dependency checks. For K8s `livenessProbe` / a restart
   * policy that must NOT loop when Postgres is briefly unreachable.
   * Docker Compose keeps using `/ready` (or `/health`) as its healthcheck.
   *
   * Unauthenticated, so no build identifier — see `/api/v1/health` above.
   */
  app.get('/api/v1/live', (c) => c.json({ status: 'live' }, 200))

  /**
   * Readiness — database reachable. Safe for load-balancer / `readinessProbe` removal
   * without restarting the process. Same DB gate as `/health`'s HTTP code.
   *
   * Unauthenticated, so no build identifier — see `/api/v1/health` above.
   */
  app.get('/api/v1/ready', async (c) => {
    const snapshot = await systemHealthSnapshot(pool)
    const dbUp = snapshot.components.find((k) => k.name === 'database')?.state === 'up'
    return c.json({ status: dbUp ? 'ready' : 'not_ready', db: dbUp ? 'up' : 'down' }, dbUp ? 200 : 503)
  })

  /**
   * Prometheus scrape endpoint (observability Niveau 1).
   *
   * FAIL-CLOSED and OFF by default (`resolveMetricsBoot`): without `METRICS_ENABLED=true` the route
   * does not exist (404); when enabled, every request must carry the bearer token.
   *
   * Pure infrastructure, zero patient data — the same snapshot the admin System Status view shows.
   */
  app.get('/metrics', async (c) => {
    if (!metrics.enabled) return c.notFound()
    if (!metricsAuthorized(c.req.header('authorization'), metrics.token)) {
      // Plain text, not a JSON problem: this endpoint answers a scraper, not the app.
      return c.text('unauthorized\n', 401)
    }
    const snapshot = await collectSystemHealth(pool)
    const body = renderPrometheus(snapshot, {
      uptimeSeconds: process.uptime(),
      residentMemoryBytes: process.memoryUsage().rss,
      jobs: await listBackgroundJobs(pool),
    })
    return c.text(body, 200, { 'Content-Type': PROMETHEUS_CONTENT_TYPE })
  })
}
