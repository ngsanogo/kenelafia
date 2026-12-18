import '@kenelafia/config/env/load'
import { serve } from '@hono/node-server'
import { Server as NodeHttpServer } from 'node:http'
import { createApp } from './app.js'
import {
  readListenPort,
  requireEnrollConfig,
  requirePayloadKeyring,
  requirePersonSessionSecret,
  requireRateLimitTopology,
  requireTokenPepper,
} from './config.js'
import { resolveMetricsBoot, skipMigrationsOnBoot } from './runtime/runtimeConfig.js'
import { createPool, runMigrations } from './db/db.js'
import { ensurePlatformOperator } from './platform/bootstrap.js'
import { ensureDemoFacility, readDemoFacilitySpec } from './demo/demoFacility.js'
import { ensurePublicDirectoryShowcase } from './demo/publicShowcase.js'
import { registerBackgroundJobs } from './jobs/backgroundJobs.js'
import { BACKGROUND_JOBS } from './jobs/backgroundJobDefinitions.js'
import { startBackgroundJobTicker } from './jobs/backgroundJobTicker.js'
import { createShutdown } from './runtime/shutdown.js'
import { assertWebhookEgressConfig } from './integrations/egress.js'
import { assertPlatformOperatorMfaConfig } from './platform/mfa.js'
import { smsConfig } from './sms/gateway.js'
import { assistantConfig } from './assistant/config.js'
import { ensureBucketReady } from './storage/s3.js'
import { markObjectStorageUnusable, resolveS3Config } from './storage/config.js'
import { errorCode, errorName, log } from './runtime/observability.js'
import {
  HTTP_HANDLER_TIMEOUT_MS,
  HTTP_HEADERS_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  HTTP_SOCKET_IDLE_TIMEOUT_MS,
} from './runtime/timeouts.js'

// Dev-only enrollment secret: required when SYNC_EXPOSE_DEV_ENROLL_SECRET=true outside production.
requireEnrollConfig()
// Whole keyring, including PREVIOUS: a malformed previous secret must fail at boot, not on first read.
requirePayloadKeyring()
requireTokenPepper()
requirePersonSessionSecret()
const metrics = resolveMetricsBoot()
// Per-replica rate limits would silently under-bound the claimed control — refuse at boot.
requireRateLimitTopology()
// Dev-only webhook loopback must never reach a production process.
assertWebhookEgressConfig()
// Platform operator MFA bypass is a demo switch — refuse it under NODE_ENV=production.
assertPlatformOperatorMfaConfig()
// SMS gateway settings once at boot; a broken config stops start.
smsConfig()
// Product assistant (ADR 0022): a broken provider config stops start the same way.
assistantConfig()

const port = readListenPort()
const hostname = process.env.HOST ?? '0.0.0.0'
const pool = createPool()

// Compose/K8s: migrate Job runs first; SKIP_MIGRATIONS=true avoids racing schema on rolling restart.
if (skipMigrationsOnBoot()) {
  log('info', 'migrations_skipped_on_boot', {
    note: 'SKIP_MIGRATIONS=true — expect sync-api-migrate (or migrate Job) to have run first',
  })
} else {
  await runMigrations(pool)
}
await ensurePlatformOperator(pool)
// Demo facility only when `.env.demo` names one; refused elsewhere.
await ensureDemoFacility(pool, readDemoFacilitySpec())
// Hosted demo directory (fictional bookable sites + plans) when PUBLIC_DIRECTORY_SHOWCASE=true.
await ensurePublicDirectoryShowcase(pool)
// Background jobs (incl. retention) run via ticker + expiring lease — safe on every replica.
await registerBackgroundJobs(pool, BACKGROUND_JOBS)

// Configured object store must be ready at start unless S3_OPTIONAL=true.
const s3 = resolveS3Config()
if (s3) {
  try {
    await ensureBucketReady()
  } catch (err) {
    log('error', 's3_bucket_unusable_refusing_start', { error: errorName(err), code: errorCode(err) })
    process.exit(1)
  }
} else {
  log('warn', 's3_optional_attachments_disabled', {
    note: 'S3_OPTIONAL=true — API runs without object storage',
  })
  markObjectStorageUnusable()
}

const app = createApp(pool)

if (metrics.enabled) {
  log('info', 'metrics_enabled', { note: 'GET /metrics requires METRICS_TOKEN bearer' })
}

log('info', 'server_started', {
  hostname,
  port,
  handlerTimeoutMs: HTTP_HANDLER_TIMEOUT_MS,
  requestTimeoutMs: HTTP_REQUEST_TIMEOUT_MS,
  headersTimeoutMs: HTTP_HEADERS_TIMEOUT_MS,
  socketIdleTimeoutMs: HTTP_SOCKET_IDLE_TIMEOUT_MS,
})

/**
 * Transport timeouts (`requestDeadline` in `app.ts` covers the handler). `requestTimeout` only
 * bounds receiving the body; `headersTimeout` covers slowloris. Neither replaces a stalled handler.
 */
const server = serve({
  fetch: app.fetch,
  port,
  hostname,
  serverOptions: {
    requestTimeout: HTTP_REQUEST_TIMEOUT_MS,
    headersTimeout: HTTP_HEADERS_TIMEOUT_MS,
  },
})

/**
 * Socket inactivity (`serve()` does not expose it; Node leaves it off). Without this, a client that
 * stops reading holds the worker after the handler returned. Bytes either way reset the timer, so a
 * slow upload on a weak link (§6) is not cut.
 */
if (server instanceof NodeHttpServer) {
  server.timeout = HTTP_SOCKET_IDLE_TIMEOUT_MS
} else {
  // Refuse rather than run with an unbounded idle socket.
  log('error', 'server_socket_timeout_unsupported', {
    note: 'serve() returned a server without http.Server.timeout — refusing to run unbounded',
  })
  process.exit(1)
}
const jobTicker = startBackgroundJobTicker(pool, BACKGROUND_JOBS)

/**
 * Drain in-flight requests before closing the pool (SIGINT for `tsx watch` / foreground containers).
 * Closing the pool under live work breaks attach-complete and forces sync backoff on deploy.
 */
const shutdown = createShutdown({
  server,
  pool,
  stopJobs: () => jobTicker.stop(),
  exit: (code) => process.exit(code),
})
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

/**
 * Must exit: registering this listener suppresses Node's default throw-on-rejection. Logging and
 * continuing would leave PoolClients checked out while health still answers green.
 */
process.on('unhandledRejection', (reason) => {
  log('error', 'unhandled_rejection', { error: errorName(reason), code: errorCode(reason) })
  process.exit(1)
})

process.on('uncaughtException', (err) => {
  log('error', 'uncaught_exception', { error: errorName(err), code: errorCode(err) })
  process.exit(1)
})
