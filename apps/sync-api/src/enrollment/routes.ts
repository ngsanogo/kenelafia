/**
 * Device enrollment: `POST /api/v1/enroll` — the exchange that mints a device token — plus the
 * dev-only `GET /api/v1/dev/enroll-secret` exposure. Two doors, never both in production:
 *  - the site installation key (`X-Site-Enroll-Token`), checked against `sites.enroll_token_hash`;
 *    the only door a production process opens;
 *  - the shared development secret (`X-Sync-Enroll-Secret`), honoured only while
 *    `legacyEnrollEnabled()` (`SYNC_EXPOSE_DEV_ENROLL_SECRET=true` outside production), which also
 *    upserts the site so a demo needs no platform provisioning.
 * `createApp` registers these routes with their absolute paths.
 */
import type { Hono } from 'hono'
import type pg from 'pg'
import type { EnrollResponse } from '@kenelafia/api-contract'
import { DEFAULT_SITE_SECURITY, validateEnrollRequest } from '@kenelafia/api-contract'
import { deviceTokenExpiry, hashToken, newToken, verifyTokenHash } from '../auth/auth.js'
import {
  devEnrollSecretExposureEnabled,
  isLegacyEnrollSecret,
  requireLegacyEnrollSecret,
} from '../config.js'
import { markBootstrapActivated } from '../platform/service.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { clientIpFromRequest, enrollRateLimiter } from '../runtime/rateLimit.js'
import { ensureSiteIdentity } from '../sites/siteIdentity.js'
import { withTenant, withTransaction } from '../db/db.js'

/**
 * A device id already owned by ANOTHER site (the takeover guard below fired).
 *
 * Thrown rather than returned so the transaction ROLLS BACK: in legacy mode the site upsert has
 * already run in this transaction, and committing it on a rejected enrolment would persist a
 * site the caller was not allowed to create.
 */
class DeviceConflictError extends Error {
  constructor() {
    super('device_conflict')
    this.name = 'DeviceConflictError'
  }
}

export function registerEnrollmentRoutes(app: Hono, pool: pg.Pool): void {
  if (devEnrollSecretExposureEnabled()) {
    app.get('/api/v1/dev/enroll-secret', (c) => {
      return c.json({ secret: requireLegacyEnrollSecret() })
    })
  }

  app.post('/api/v1/enroll', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = enrollRateLimiter.take(`enroll:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateEnrollRequest(raw)
    if (!parsed.ok) {
      return validationProblem(c, parsed.errors)
    }
    const body = parsed.value

    const siteEnrollToken = c.req.header('X-Site-Enroll-Token')?.trim()
    // False outside the development stack, and compared in constant time inside it.
    const legacyMode = isLegacyEnrollSecret(c.req.header('X-Sync-Enroll-Secret')?.trim())

    if (!legacyMode) {
      if (!siteEnrollToken) {
        return problem(c, 'enroll.missing_token')
      }
      const { rows: siteRows } = await pool.query<{
        id: string
        name: string
        code_prefix: string
        status: string
        enroll_token_hash: string | null
      }>('SELECT id, name, code_prefix, status, enroll_token_hash FROM sites WHERE id = $1', [
        body.siteId,
      ])
      const site = siteRows[0]
      if (!site || site.status === 'deleted') {
        return problem(c, 'site.not_found')
      }
      if (site.status === 'suspended') {
        return problem(c, 'site.suspended')
      }
      if (!site.enroll_token_hash || !verifyTokenHash(siteEnrollToken, site.enroll_token_hash)) {
        return problem(c, 'enroll.invalid_token')
      }
      if (body.siteName !== site.name || body.codePrefix.toUpperCase() !== site.code_prefix) {
        return problem(c, 'site.metadata_mismatch')
      }
    }

    const token = newToken()
    const tokenHash = hashToken(token)
    try {
      await withTransaction(pool, async (client) => {
        if (legacyMode) {
          // Match platform provisioning: write DEFAULT_SITE_SECURITY explicitly (same as the
          // column default after 005_site_security_defaults.sql). Do not touch it on conflict —
          // a provisioned site keeps the settings it already holds.
          await client.query(
            `INSERT INTO sites (id, name, code_prefix, verified_at, security_settings)
             VALUES ($1, $2, $3, now(), $4::jsonb)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, code_prefix = EXCLUDED.code_prefix`,
            [body.siteId, body.siteName, body.codePrefix, JSON.stringify(DEFAULT_SITE_SECURITY)],
          )
        }
        /**
         * Cross-site device takeover guard. `devices.id` is a GLOBAL primary key and a client-chosen
         * UUID — not a secret — so a caller enrolling under their own site must never be able to
         * re-mint the token of a device id belonging to ANOTHER site (or to a privileged user on the
         * same site): `authMiddleware` would then resolve the attacker's token to the victim's tenant
         * and role.
         *
         * `WHERE devices.site_id = EXCLUDED.site_id` makes a conflict on a device owned by a different
         * site touch nothing; `RETURNING` yields no row, so `rowCount === 0` flags the collision. And
         * `user_id = NULL` on update: `/enroll` is the no-user path (installation key or the
         * development secret), so it always fails closed to role=null — a device previously bound by
         * `/facility/login` and re-enrolled here loses its role until someone signs in again.
         */
        const deviceUpsert = await client.query(
          `INSERT INTO devices (id, site_id, label, token_hash, expires_at, user_id)
         VALUES ($1, $2, $3, $4, $5, NULL)
         ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label,
                                        token_hash = EXCLUDED.token_hash,
                                        expires_at = EXCLUDED.expires_at,
                                        user_id = NULL
         WHERE devices.site_id = EXCLUDED.site_id
         RETURNING id`,
          [body.deviceId, body.siteId, body.deviceLabel ?? null, tokenHash, deviceTokenExpiry()],
        )
        if (deviceUpsert.rowCount === 0) throw new DeviceConflictError()
      })
    } catch (err) {
      if (err instanceof DeviceConflictError) return problem(c, 'enroll.device_conflict')
      throw err
    }

    if (!legacyMode) {
      await markBootstrapActivated(pool, body.siteId)
    }

    // Instance identity from the very first exchange: a workstation re-enrolling because
    // its token was refused must learn HERE that the server has been replaced. Learning it only on
    // the next `/status` would leave a window in which it pushes against a stranger.
    const identity = await withTenant(pool, body.siteId, (client) =>
      ensureSiteIdentity(client, body.siteId),
    )

    const resp: EnrollResponse = {
      ...identity,
      token,
      siteId: body.siteId,
      deviceId: body.deviceId,
      enrolledAt: new Date().toISOString(),
    }
    return c.json(resp)
  })
}
