/**
 * The jobs the registry runs.
 *
 * Each sweep walks EVERY site, not only the ones whose workstations happen to push: a facility
 * that has gone quiet still owes the retention `docs/compliance/retention-policy.md` declares.
 *
 * The per-site loop is explicit rather than a single unscoped `DELETE`, because
 * `entities.payload` is encrypted per site: stripping a tombstone means decrypting and re-sealing
 * it under that site's key (`withTenant` also sets `app.current_site`, which the RLS policies
 * require). `client_telemetry` and `platform_sessions` carry no per-site key, so those sweep in one
 * statement.
 */
import type pg from 'pg'
import type { BackgroundJob } from './backgroundJobs.js'
import { withTenant, withTransaction } from '../db/db.js'
import { purgeExpiredTombstones } from '../sites/entityPurge.js'
import { sweepOffboardedSites } from '../sites/siteOffboardingPurge.js'
import { purgeOldAccessAudit } from '../audit/accessAuditPurge.js'
import { purgeOldTelemetry } from '../runtime/telemetry.js'
import { purgeExpiredPlatformSessions } from '../platform/auth.js'
import { purgeOldIntegrationEvents } from '../integrations/retention.js'
import { purgeExpiredManageLinks, purgeOldBookings } from '../booking/retention.js'
import { planAllReminders, sendAllDue } from '../sms/service.js'
import { planAllOffers } from '../booking/offers.js'
import { purgeOldLeads } from '../commercial/service.js'
import {
  retentionPurgeAuthorization,
  retentionRefusalMessage,
  type RetentionWindowVar,
} from '../sites/retentionAuthorization.js'
import { errorName, log } from '../runtime/observability.js'

/**
 * The window a destructive sweep may use, or `null` when this deployment has not authorised
 * destruction (see `retentionAuthorization.ts` for why absence must refuse).
 *
 * Refusal is LOGGED AND SKIPPED, not thrown. A throw would age `last_success_at` and light up the
 * staleness metric — which reads as "this job is broken", sending an operator to look for a bug that
 * is not there. The condition is a deliberate, correct state: nothing is destroyed because nobody
 * has said what may be. "Fails closed" is not the same as "healthy", so
 * the refusal is not silent either: it names the variable, the consequence and the remedy on every
 * cycle, and `retention_purge_refused` is a distinct event an operator can alert on.
 */
function authorizedWindow(windowVar: RetentionWindowVar, job: string): number | null {
  const auth = retentionPurgeAuthorization(process.env, windowVar)
  if (auth.authorized) return auth.days
  log('warn', 'retention_purge_refused', {
    job,
    window: windowVar,
    reason: auth.reason,
    remedy: retentionRefusalMessage(windowVar, auth.reason),
  })
  return null
}

/** Every site id, read OUTSIDE a tenant scope — the query the RLS bias made impossible. */
async function allSiteIds(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM sites ORDER BY id')
  return rows.map((r) => r.id)
}

/**
 * Run a per-site sweep across every site, tolerating a failure on one of them.
 *
 * A site whose sweep throws must not stop the sweep of the next site — one corrupt facility would
 * otherwise freeze retention for the whole deployment. The failure is logged by name and RE-THROWN
 * at the end, so the job is recorded as failed and `last_success_at` keeps ageing: a partial sweep
 * is not a success, and the metric must show the gap.
 */
async function forEachSite(
  pool: pg.Pool,
  job: string,
  sweep: (client: pg.PoolClient, siteId: string) => Promise<number>,
): Promise<number> {
  let affected = 0
  const failed: string[] = []
  for (const siteId of await allSiteIds(pool)) {
    try {
      affected += await withTenant(pool, siteId, (client) => sweep(client, siteId))
    } catch (err) {
      failed.push(siteId)
      // Site id only — never a row value.
      log('warn', 'background_job_site_failed', { job, site: siteId, error: errorName(err) })
    }
  }
  if (failed.length > 0) {
    throw new Error(`${job} failed on ${failed.length} site(s)`)
  }
  return affected
}

/**
 * Tombstone PHI purge across every site.
 *
 * Distinct from {@link forEachSite} because `purgeExpiredTombstones` must NOT throw on an unreadable
 * row — a throw inside `withTenant` would roll back the readable strips it made in the same batch,
 * and the poisoned page would be re-selected forever. So each site COMMITS the strips it managed and
 * returns its unreadable COUNT; the outcome is decided here, AFTER the commits. A non-zero unreadable
 * count (a retired key generation, a tampered ciphertext) means PHI past retention still sits in the
 * DB — so the job is not a success: it throws, `last_success_at` keeps ageing, and the metric shows
 * the gap, exactly as a failing site does for `forEachSite` — but the readable rows still progressed.
 */
async function sweepTombstonesAcrossSites(pool: pg.Pool, now: Date): Promise<number> {
  // Checked ONCE, before any site is touched: an unauthorised window is a property of the
  // deployment, not of a site, and re-deciding it per site would log the same refusal N times.
  const retentionDays = authorizedWindow('TOMBSTONE_RETENTION_DAYS', 'tombstone-phi-purge')
  if (retentionDays === null) return 0

  let purged = 0
  let unreadable = 0
  const failed: string[] = []
  for (const siteId of await allSiteIds(pool)) {
    try {
      const result = await withTenant(pool, siteId, (client) =>
        purgeExpiredTombstones(client, siteId, now, retentionDays),
      )
      purged += result.purged
      unreadable += result.unreadable
    } catch (err) {
      failed.push(siteId)
      log('warn', 'background_job_site_failed', {
        job: 'tombstone-phi-purge',
        site: siteId,
        error: errorName(err),
      })
    }
  }
  if (failed.length > 0 || unreadable > 0) {
    throw new Error(
      `tombstone-phi-purge incomplete: ${failed.length} site error(s), ${unreadable} unreadable row(s)`,
    )
  }
  return purged
}

/**
 * Default cadences. Hourly is frequent enough that a sweep's own interval is never the bottleneck
 * on retention; an operator can re-space any of them with an UPDATE — that is why they live in a
 * table.
 */
export const BACKGROUND_JOBS: readonly BackgroundJob[] = [
  {
    name: 'tombstone-phi-purge',
    intervalMinutes: 60,
    run: (pool, now) => sweepTombstonesAcrossSites(pool, now),
  },
  {
    name: 'access-audit-purge',
    intervalMinutes: 60,
    run: (pool, now) =>
      forEachSite(pool, 'access-audit-purge', (client) => purgeOldAccessAudit(client, now)),
  },
  {
    // Remove the PHI of facilities offboarded past their retention window. Its own
    // sweep, not `forEachSite`, because it walks the SITES table (offboarded + past window), not
    // every site, and because erasing attachment bytes is an object-store call that must fail the
    // job — not be swallowed — when the store cannot confirm the delete.
    name: 'offboarded-site-purge',
    intervalMinutes: 60,
    run: (pool, now) => {
      const days = authorizedWindow('SITE_OFFBOARDING_RETENTION_DAYS', 'offboarded-site-purge')
      return days === null ? Promise.resolve(0) : sweepOffboardedSites(pool, now, days)
    },
  },
  {
    name: 'telemetry-purge',
    intervalMinutes: 60,
    // `client_telemetry` has no per-site key material, so one statement covers every tenant.
    // Through `withTransaction` for the release hygiene rather than for the transaction: a lone
    // DELETE is atomic either way, but a hand-rolled checkout hands a connection killed mid-purge
    // straight back to the pool, where the failure would land on somebody else's request.
    run: (pool, now) => withTransaction(pool, (client) => purgeOldTelemetry(client, now)),
  },
  {
    // The outbound event log of facility integrations, past its fixed window. Per site,
    // under the tenant role, because the table is RLS-scoped like every other `site_id` table.
    name: 'integration-event-purge',
    intervalMinutes: 60,
    run: (pool, now) =>
      forEachSite(pool, 'integration-event-purge', (client, siteId) =>
        purgeOldIntegrationEvents(client, siteId, now),
      ),
  },
  {
    // What online booking keeps — the identity a patient typed, the changes they asked for, their
    // manage links — a month past the visit. Fixed, like the event log's.
    name: 'online-booking-purge',
    intervalMinutes: 60,
    run: async (pool, now) => {
      const rows = await forEachSite(pool, 'online-booking-purge', (client, siteId) =>
        purgeOldBookings(client, siteId, now),
      )
      return rows + (await purgeExpiredManageLinks(pool, now))
    },
  },
  {
    // Text messages: the reminders of the next two days are planned every five minutes,
    // and what is due leaves every minute. Both do nothing on a server without a gateway.
    name: 'sms-plan',
    intervalMinutes: 5,
    run: (pool, now) => planAllReminders(pool, now),
  },
  {
    name: 'sms-send',
    intervalMinutes: 1,
    run: (pool) => sendAllDue(pool),
  },
  {
    // Earlier free times for the patients who asked; `sms-send` sends them.
    name: 'sms-offers',
    intervalMinutes: 5,
    run: (pool) => planAllOffers(pool),
  },
  {
    // Prospects' demo requests: a converted or declined one 180 days after its last
    // change, an open one a year after. Control plane, so one statement covers them all.
    name: 'sales-lead-purge',
    intervalMinutes: 24 * 60,
    run: (pool, now) => purgeOldLeads(pool, now),
  },
  {
    name: 'platform-session-purge',
    intervalMinutes: 15,
    run: async (pool) => {
      await purgeExpiredPlatformSessions(pool)
      // The delete reports no count today; 0 means "nothing to report", not "nothing deleted".
      return 0
    },
  },
]
