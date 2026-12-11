import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import type pg from 'pg'
import {
  SYNC_LIMITS,
  validateDataFeedCursor,
  validateEntityKind,
  validatePullLimit,
  type PurgeFeedPage,
} from '@kenelafia/api-contract'
import { authMiddleware, getAuth, requirePermission } from '../auth/auth.js'
import { isDatabaseUnavailable } from '../db/db.js'
import { dataFeedRateLimiter, dataSummaryRateLimiter } from '../runtime/rateLimit.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { parsePurgeSince } from '../sync/service.js'
import { dataSummaryAudited, purgeFeedPageAudited, pullDataEntitiesAudited } from './service.js'
import { exportSiteOmopCdm, OmopTooFewPersonsError } from '../omop/exportService.js'
import { OmopPseudonymKeyError } from '../omop/pseudonym.js'

/**
 * `/api/v1/data` — the data-extraction API for the facility's data engineers.
 *
 * Read-only, cursor-based, made for unattended ELT into a warehouse:
 *   - `GET /summary`  — per-kind volumetry + purge head, to plan and verify a load;
 *   - `GET /entities` — one page of FULL decrypted payloads, in the order the changes were
 *                       accepted, audited;
 *   - `GET /purges`   — the erasure feed: every row a warehouse must delete downstream (Art. 17
 *                       does not stop at our database).
 *   - `GET /omop`     — OMOP CDM 5.4 ZIP of the patients who permitted research (made
 *                       pseudonymised and date-shifted), same builders as the PWA
 *                       research export, journalled as `DataFeedOmop`.
 *
 * AUTH: device bearer + `warehouse:read` (and see the gate below for why it is not
 * `data:export`) — the same machinery as every workstation (enroll a headless device, bind it to a
 * `DataEngineer` user). No person-session JWT, unlike the workstation pull: the caller
 * is an unattended ETL job, with no person at a keyboard to prove presence every twenty minutes.
 * The credential is the narrowest one the product has instead — the `DataEngineer` role, which holds
 * no screen, clinical or research permission (its list is `ROLE_PERMISSIONS.DataEngineer` in
 * `packages/api-contract/src/rbac.ts`) — and every page is journalled in the same transaction as
 * the read.
 * The audit row names the BOUND user, so a token with no user binding is refused — an anonymous
 * bulk read of patient data must be impossible, not merely unattributed.
 *
 * This feed is not FHIR: it is the raw, lossless surface an ELT pipeline wants. FHIR is read from
 * `/api/v1/fhir/R4`, and OMOP for the warehouse is the `/omop` route (an export-time
 * shape — never the live schema).
 */

export function createDataRoutes(pool: pg.Pool): Hono {
  const data = new Hono()

  data.use('*', authMiddleware(pool))

  data.use('*', async (c: Context, next: Next) => {
    const { deviceId } = getAuth(c)
    const limited = dataFeedRateLimiter.take(`data:${deviceId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    return next()
  })

  data.use('*', async (c: Context, next: Next) => {
    // `warehouse:read`, NOT `data:export`: the in-app export permission is held by every
    // senior clinical and governance role, so gating this mount on it handed the facility's whole
    // identified corpus to four roles by side effect. One machine surface, one dedicated permission.
    const denied = await requirePermission(c, 'warehouse:read')
    if (denied) return denied
    // The audit journal must name a person (§5): a device token that no facility login ever bound
    // to a user could only produce anonymous bulk reads — refused, fail-closed.
    if (!getAuth(c).userId) return problem(c, 'auth.role_required')
    return next()
  })

  data.get('/summary', async (c) => {
    const auth = getAuth(c)
    // Tighter budget than the feed: this is a full per-kind aggregate, not a keyset page.
    const limited = dataSummaryRateLimiter.take(`data-summary:${auth.deviceId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const summary = await dataSummaryAudited(pool, {
      siteId: auth.siteId,
      deviceId: auth.deviceId,
      // Non-null: the group middleware refused any token without a bound user.
      userId: auth.userId!,
    })
    return c.json({ ...summary, serverTime: new Date().toISOString() })
  })

  data.get('/entities', async (c) => {
    const auth = getAuth(c)

    const kindParsed = validateEntityKind(c.req.query('kind'))
    if (!kindParsed.ok) return validationProblem(c, kindParsed.errors)
    const entityType = kindParsed.value

    const sinceParsed = validateDataFeedCursor(c.req.query('since'))
    if (!sinceParsed.ok) return validationProblem(c, sinceParsed.errors)

    const limitParsed = validatePullLimit(c.req.query('limit'))
    if (!limitParsed.ok) return validationProblem(c, limitParsed.errors)
    const limit = limitParsed.value ?? SYNC_LIMITS.defaultPullLimit

    let page: Awaited<ReturnType<typeof pullDataEntitiesAudited>>
    try {
      page = await pullDataEntitiesAudited(
        pool,
        // Non-null: the group middleware refused any token without a bound user.
        { siteId: auth.siteId, deviceId: auth.deviceId, userId: auth.userId! },
        entityType,
        sinceParsed.value,
        limit,
      )
    } catch (err) {
      if (isDatabaseUnavailable(err)) throw err
      // Entity type only — never the row content.
      log('error', 'data_feed_failed', {
        entityType,
        error: errorName(err),
        code: errorCode(err),
      })
      return problem(c, 'sync.entity_unreadable')
    }

    const last = page.rows[page.rows.length - 1]
    return c.json({
      entities: page.rows,
      /**
       * TWO separate questions, deliberately two fields:
       *  - `hasMore` — keep pulling NOW (this page was full);
       *  - `nextSince` — resume HERE next run, whether or not the stream is drained.
       *
       * Conflating them — returning a cursor only on a full page — would leave an incremental
       * pipeline with no resume point at end-of-stream. Absent only on an EMPTY page — there is
       * nothing to resume from, so the caller keeps the cursor it already had.
       */
      hasMore: page.rows.length === limit && page.rows.length > 0,
      nextSince: last ? String(last.changeSeq) : undefined,
      serverTime: new Date().toISOString(),
    })
  })

  data.get('/omop', async (c) => {
    const auth = getAuth(c)
    // Same tighter budget as /summary: a full-site CDM build is not a keyset page.
    const limited = dataSummaryRateLimiter.take(`data-omop:${auth.deviceId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    try {
      const result = await exportSiteOmopCdm(pool, {
        siteId: auth.siteId,
        deviceId: auth.deviceId,
        userId: auth.userId!,
      })
      c.header('Content-Type', 'application/zip')
      c.header('Content-Disposition', `attachment; filename="${result.archive.filename}"`)
      c.header('X-Kenelafia-Omop-Persons', String(result.persons))
      c.header('X-Kenelafia-Omop-Without-Consent', String(result.withoutConsent))
      c.header('X-Kenelafia-Omop-Concepts-Resolved', String(result.conceptsResolved))
      return c.body(Buffer.from(result.archive.bytes))
    } catch (err) {
      if (err instanceof OmopPseudonymKeyError) return problem(c, 'data.omop_pseudonym_key_missing')
      if (err instanceof OmopTooFewPersonsError) return problem(c, 'data.omop_too_few_persons')
      if (isDatabaseUnavailable(err)) throw err
      log('error', 'data_omop_failed', {
        error: errorName(err),
        code: errorCode(err),
      })
      return problem(c, 'sync.entity_unreadable')
    }
  })

  data.get('/purges', async (c) => {
    const auth = getAuth(c)
    const limitParsed = validatePullLimit(c.req.query('limit'))
    if (!limitParsed.ok) return validationProblem(c, limitParsed.errors)
    const limit = limitParsed.value ?? SYNC_LIMITS.defaultPullLimit

    // Shared cursor parser + page builder with the workstation purge feed: one implementation,
    // so a cursor fix can never land on one mount and miss the other.
    const sinceParsed = parsePurgeSince(c.req.query('since'))
    if (!sinceParsed.ok) {
      return validationProblem(c, [{ field: 'since', code: 'validation.invalid_type' }])
    }

    const page = await purgeFeedPageAudited(
      pool,
      // Non-null: the group middleware refused any token without a bound user.
      { siteId: auth.siteId, deviceId: auth.deviceId, userId: auth.userId! },
      sinceParsed.value,
      limit,
    )
    return c.json({ ...page, serverTime: new Date().toISOString() } satisfies PurgeFeedPage)
  })

  return data
}
