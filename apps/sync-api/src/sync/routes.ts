/**
 * Authenticated sync group: everything a workstation does under `/api/v1/sync/*` — push, access
 * audit, telemetry (write and admin read), status, system health, review queue, entity pull and
 * the erasure feed. HTTP gates and problem mapping live here; SQL and helpers live in
 * `./service.js` (the `facility/` pattern).
 *
 * `registerSyncRoutes` registers onto the `authed` sub-app that `createApp` builds: the auth gate
 * (`authMiddleware`) is installed on it BEFORE this call, the `attachments/` group is mounted
 * after it, and the sub-app is then mounted at `/api/v1/sync` — the exact structure and order the
 * routes had inline. Registering absolute paths on the root app instead would change the
 * middleware scope (a bare `/api/v1/sync` answers 401 through `use('*')` today, not 404).
 *
 * Person-session JWT: required by the group on every route below —
 * push, audit, the entity pull, the review queue — BEFORE the handler runs, except the reasoned
 * device-bearer-only exemptions listed in `../personSessionScope.ts` (`/status`, `/summary`,
 * `/telemetry`, `/purges`). Adding a route here gates it by default.
 */
import { bodyLimit } from 'hono/body-limit'
import type { Context, Hono, Next } from 'hono'
import type pg from 'pg'
import {
  type ProblemCode,
  type PurgeFeedPage,
  type SyncReviewRequeueResponse,
  type TelemetryCountersResponse,
  type TelemetryPushResponse,
  SYNC_LIMITS,
} from '@kenelafia/api-contract'
import {
  canReadEntityWithRevokes,
  hasPermission,
  isSyncableEntityKind,
  mergedRecordForPull,
  stripSealedCleartext,
  validateAccessAuditBatch,
  validateEntityKind,
  validatePullLimit,
  validatePushChangesRequest,
  validateSinceHlc,
  validateSinceSeq,
  validateTelemetryPushRequest,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { loadUserRevokes } from './apply/authz.js'
import {
  loadSensitiveEncounterIds,
  mayReadSensitiveClinical,
  projectPulledPayload,
} from './sensitiveAccess.js'
import { getAuth, requirePermission } from '../auth/auth.js'
import { patientAccessForRole, projectPatientsForCaller } from '../crypto/identityVault.js'
import { syncPushRateLimiter } from '../runtime/rateLimit.js'
import {
  applyPushBatch,
  PushPreconditionError,
  requeueReviewedChange,
  toPushResponse,
  type PushPreconditionCode,
} from './apply.js'
import { isDatabaseUnavailable, withTenant } from '../db/db.js'
import { DIRECTORY_CARD_KINDS, forgetDirectoryCard } from '../booking/directory.js'
import { upsertTelemetryCounters } from '../runtime/telemetry.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { getPersonSession, optionalPersonSession } from '../auth/personSessionScope.js'
import { accessAuditSessionId } from '../audit/accessAuditDigest.js'
import {
  decryptEntityPayloads,
  dismissSyncReview,
  getSyncStatus,
  getSyncSummary,
  insertAccessAuditBatch,
  listSyncReview,
  listTelemetryCounters,
  parsePurgeSince,
  pullEntityRows,
  pullEntityRowsBySeq,
  purgeAttachmentObjects,
  purgeFeedPage,
} from './service.js'

/**
 * Maps each typed push-precondition failure to its RFC 9457 problem code. `satisfies Record<…>`
 * makes it exhaustive: a new `PushPreconditionCode` fails to compile here until it is mapped, so
 * the class can never silently fall through to a 500 the way a missing `if (message === …)` would.
 */
const PUSH_PRECONDITION_PROBLEM = {
  site_mismatch: 'sync.site_mismatch',
  device_mismatch: 'sync.device_mismatch',
} satisfies Record<PushPreconditionCode, ProblemCode>

/** Registers every sync route, in the order it had in `app.ts`. Paths are relative to the
 * `/api/v1/sync` mount performed by `createApp`. */
export function registerSyncRoutes(authed: Hono, pool: pg.Pool): void {
  // Tighter per-device cap on the expensive mutating path, before the body limit so a flood
  // is refused without even reading the body. This is in ADDITION to the group limiter installed in
  // `createApp`; push is bounded by whichever binds first.
  authed.use('/push', async (c: Context, next: Next) => {
    const { deviceId } = getAuth(c)
    const limited = syncPushRateLimiter.take(`push:${deviceId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    return next()
  })
  // Explicit body ceiling on push. `createApp` installs the SAME ceiling app-wide, so this is
  // belt-and-suspenders — kept on purpose: it pins the mutating path's limit next to the route that
  // depends on it, independent of how Hono orders parent vs. mounted-sub-app middleware.
  authed.use(
    '/push',
    bodyLimit({
      maxSize: SYNC_LIMITS.maxPushBodyBytes,
      onError: (c) => problem(c, 'request.payload_too_large'),
    }),
  )

  authed.post('/push', async (c) => {
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePushChangesRequest(raw)
    if (!parsed.ok) {
      return validationProblem(c, parsed.errors)
    }
    try {
      const person = getPersonSession(c)
      const result = await withTenant(pool, auth.siteId, (client) =>
        applyPushBatch(client, auth.siteId, auth.deviceId, parsed.value, auth.role, auth.userId, {
          authoritativeUserId: person.sub,
          sessionId: accessAuditSessionId(person.sub, person.authTime),
        }),
      )
      // After COMMIT: erase the store objects of any attachment tombstoned in this batch.
      const purge = await purgeAttachmentObjects(pool, auth.siteId, result.purgedAttachmentIds)
      // After COMMIT too: the directory reads the facility's new motives or agendas.
      if (parsed.value.changes.some((change) => DIRECTORY_CARD_KINDS.has(change.entityType))) {
        forgetDirectoryCard(auth.siteId)
      }
      // Retention is no longer grafted onto this route: `tombstone-phi-purge` runs from the
      // background-job registry, for EVERY site, whatever traffic a facility does or does not
      // send.
      const body = toPushResponse(result)
      if (purge.failed > 0) body.attachmentPurgeFailed = purge.failed
      return c.json(body)
    } catch (err) {
      // applyPushBatch signals a body/token contradiction with a TYPED error. Anything
      // else is a real fault and belongs to the central handler, not to the client.
      if (err instanceof PushPreconditionError) return problem(c, PUSH_PRECONDITION_PROBLEM[err.code])
      throw err
    }
  })

  authed.use(
    '/audit',
    bodyLimit({
      maxSize: SYNC_LIMITS.maxPushBodyBytes,
      onError: (c) => problem(c, 'request.payload_too_large'),
    }),
  )

  authed.post('/audit', async (c) => {
    const person = getPersonSession(c)
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsedBatch = validateAccessAuditBatch(raw)
    if (!parsedBatch.ok) return validationProblem(c, parsedBatch.errors)
    const batch = parsedBatch.value
    if (batch.events.length > SYNC_LIMITS.maxChangesPerPush) {
      return problem(c, 'audit.batch_too_large')
    }

    /**
     * A role is required here, but no particular permission: journalling one's own reads is part of
     * the job of every authenticated role, so a workstation enrolled without a user session
     * (`role = null`) must still be refused — what is refused is the absence of an identity, not a
     * specific permission.
     *
     * With a person JWT, `authoritative_user_id` is `jwt.sub`. Events whose `userId` disagrees are
     * STORED and labelled `mismatch` (counted `unattested`), never dropped: a regulatory journal on
     * shared, intermittently-connected workstations must keep the previous clinician's access trail
     * even when it is flushed under the next person's session, and a forgery is more useful surfaced
     * than erased.
     */
    if (!auth.role) return problem(c, 'auth.role_required')

    const { accepted, rejected, failed, unattested } = await insertAccessAuditBatch(
      pool,
      auth,
      batch.events,
      {
        authoritativeUserId: person.sub,
        sessionId: accessAuditSessionId(person.sub, person.authTime),
      },
    )

    // Opportunistic retention: no cron in this deployment. Ride the audit write path so a facility
    // that actually journals also ages out old rows. Isolated — a sweep failure must not hide the
    // accepted/rejected/failed counts the client needs for its own retry decisions.
    /**
     * Four counts, none of them a lie. `accepted` = rows durably stored (COMMIT will keep them,
     * because SAVEPOINTs isolate every failure). `rejected` = permanently malformed, dropped on
     * purpose. `failed` = a transient DB fault the client must re-send. `unattested` = stored rows
     * whose author the server could not verify against the token. A client that reads these knows
     * exactly whether its regulatory journal has holes — and, via `failed`, whether to retry.
     */
    return c.json({ accepted, rejected, failed, unattested, serverTime: new Date().toISOString() })
  })

  /**
   * Workstation telemetry. Aggregated technical counters, no patient data.
   *
   * DELIBERATE EXCEPTION: writing is allowed to any enrolled device, INCLUDING one whose
   * `auth.role` is null. Everywhere else in this file a null role is the fail-closed case, rightly
   * so — but a workstation that crashes at login, or one enrolled but not yet assigned a user, is
   * exactly the workstation whose failures we need to hear about; gating this on a role would
   * silence the broken machines and leave only the healthy ones reporting.
   *
   * This rests entirely on the payload being unable to carry anything sensitive: every field is
   * validated against the closed vocabulary below before it reaches SQL. Do not turn this into a
   * role check without removing the reason it exists.
   */
  authed.post('/telemetry', async (c) => {
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateTelemetryPushRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)

    const now = new Date()
    const outcome = await withTenant(pool, auth.siteId, async (client) => {
      const res = await upsertTelemetryCounters(
        client,
        auth.siteId,
        auth.deviceId,
        parsed.value.counters,
        now,
      )
      return res
    })

    // `skipped` is reported, never silent: a workstation whose clock is wrong should be able to
    // find that out rather than quietly lose its counters.
    return c.json({
      accepted: outcome.accepted,
      skipped: outcome.skipped,
      serverTime: now.toISOString(),
    } satisfies TelemetryPushResponse)
  })

  /**
   * Reading is admin-only (`admin:sync`), the same audience as the sync review queue. The asymmetry with the write path above is intentional and is the whole
   * design: anyone may report a failure, only an administrator may study the establishment's.
   */
  authed.get('/telemetry', async (c) => {
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const auth = getAuth(c)
    const body = await listTelemetryCounters(pool, auth.siteId)
    return c.json(body satisfies TelemetryCountersResponse)
  })

  authed.get('/status', async (c) => {
    const auth = getAuth(c)
    // Any enrolled device needs its own lastSyncAt and the instance identity (divergence gate,
    // sync badge) — those are served on the device bearer alone. The facility-wide counters are an
    // inventory of the establishment's records, so they are served only to `admin:sync` (the band
    // of /review) with a VERIFIED person session (the rule for facility data), and only
    // for the kinds that role may read after revokes (the filter /summary applies).
    const counted = hasPermission(auth.role, 'admin:sync') && (await optionalPersonSession(c)) !== null
    const revoke = counted
      ? await withTenant(pool, auth.siteId, (client) =>
          loadUserRevokes(client, auth.siteId, auth.userId, requirePayloadKeyring()),
        )
      : []
    const body = await getSyncStatus(pool, auth.siteId, auth.deviceId, {
      countsForRole: counted ? auth.role : undefined,
      revoke,
    })
    return c.json(body)
  })

  /**
   * "What changed?" probe — the site's max HLC per readable type + max purge seq, so a
   * workstation can pull ONLY the kinds that moved instead of one GET per kind every cycle.
   *
   * Device bearer only (an exemption in `personSessionScope.ts`, unlike `/entities`): it reads no
   * clinical entity state and mutates nothing. RBAC is enforced INSIDE `getSyncSummary`
   * via the same `canReadEntityWithRevokes` gate as `/entities/:entityType` — a role never sees a
   * kind it may not read, so `role = null` fails closed exactly as the pull route does. No admin
   * gate: this is strictly less than what `/entities/:type` already serves the same role.
   */
  authed.get('/summary', async (c) => {
    const auth = getAuth(c)
    const revoke = await withTenant(pool, auth.siteId, (client) =>
      loadUserRevokes(client, auth.siteId, auth.userId, requirePayloadKeyring()),
    )
    const body = await getSyncSummary(pool, auth.siteId, auth.role, revoke)
    return c.json(body)
  })

  authed.get('/review', async (c) => {
    // The review queue is an admin surface (gated `admin:sync` in the browser; the server must
    // enforce it too). It exposes entityType/entityId of parked clinical changes and lets a caller
    // dismiss/replay them — no business of a low-privilege or role-less device (security review).
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const auth = getAuth(c)
    const body = await listSyncReview(pool, auth.siteId)
    return c.json(body)
  })

  authed.delete('/review/:changeId', async (c) => {
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const auth = getAuth(c)
    const changeId = c.req.param('changeId')
    if (!changeId || changeId.length > 128) {
      return validationProblem(c, [{ field: 'changeId', code: 'validation.invalid_uuid_v4' }])
    }
    const body = await dismissSyncReview(pool, auth.siteId, changeId)
    return c.json(body)
  })

  /**
   * Replay a parked change server-side. Not a "mark for re-push": the change is re-applied here and
   * the response carries the real verdict (see {@link requeueReviewedChange}).
   */
  authed.post('/review/:changeId/requeue', async (c) => {
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const auth = getAuth(c)
    const changeId = c.req.param('changeId')
    if (!changeId || changeId.length > 128) {
      return validationProblem(c, [{ field: 'changeId', code: 'validation.invalid_uuid_v4' }])
    }
    const outcome = await withTenant(pool, auth.siteId, (client) =>
      requeueReviewedChange(client, auth.siteId, changeId),
    )
    if (outcome.status === 'not_found') {
      return problem(c, 'sync.review_not_found')
    }
    if (outcome.status === 'not_retryable') {
      // Deterministic rejection — replaying re-derives the same verdict, so refuse loudly rather
      // than let the UI imply the change might land next time.
      return problem(c, 'sync.not_retryable', { reason: outcome.reason })
    }
    return c.json(outcome.result satisfies SyncReviewRequeueResponse)
  })

  authed.get('/entities/:entityType', async (c) => {
    const auth = getAuth(c)
    const entityTypeRaw = c.req.param('entityType')
    const kindParsed = validateEntityKind(entityTypeRaw)
    if (!kindParsed.ok) {
      return validationProblem(c, kindParsed.errors)
    }
    const entityType = kindParsed.value

    /**
     * Replication scope, enforced BEFORE the role gate.
     *
     * The write side parks non-replicated kinds, but rows written by any other path must not be
     * readable here either: a one-sided boundary still leaks. Answered as
     * an invalid parameter value, not 403, because 403 would imply a larger role could read it;
     * this route serves these kinds to nobody. Legitimate clients never ask, `pullAll` iterates
     * `SYNCABLE_ENTITY_KINDS`.
     */
    if (!isSyncableEntityKind(entityType)) {
      return validationProblem(c, [{ field: 'entityType', code: 'validation.unknown_value' }])
    }

    /**
     * SERVER-SIDE RBAC — the browser's gate is not a gate.
     *
     * This route is directly callable with any valid device token, so a workstation signed in as a
     * role without `clinical:read` (a cashier, a researcher) must not be able to pull identifying
     * patient/clinical data in clear — that would break "least privilege" and "a researcher never
     * sees identifying data". The role is resolved fresh per request (auth.role) and enforced here,
     * AFTER subtracting the caller's live UserPolicy revokes (same discipline as the write path).
     *
     * FAIL-CLOSED: `auth.role === null` reads NO PHI, only the function-critical non-PHI kinds. This
     * route requires a person session, so a device with no signed-in user never reaches it; a null
     * role here means the session's account row is gone, and that must read nothing either.
     *
     * 403, which the client treats as "skip this entity type", never as a re-enrolment trigger.
     */
    const revoke = await withTenant(pool, auth.siteId, (client) =>
      loadUserRevokes(client, auth.siteId, auth.userId, requirePayloadKeyring()),
    )
    if (!canReadEntityWithRevokes(auth.role, revoke, entityType)) {
      return problem(c, 'auth.role_required')
    }

    const sinceParsed = validateSinceHlc(c.req.query('sinceHlc'))
    if (!sinceParsed.ok) {
      return validationProblem(c, sinceParsed.errors)
    }
    const sinceHlc = sinceParsed.value

    // ADR 0006. A workstation that sends `sinceSeq` gets the numbered order, and `changeSeqs` in the
    // answer tells it so. One that does not keeps the previous cursor.
    const seqParsed = validateSinceSeq(c.req.query('sinceSeq'))
    if (!seqParsed.ok) {
      return validationProblem(c, seqParsed.errors)
    }
    const sinceSeq = seqParsed.value
    // ADR 0007. The workstation seals what it receives: send the record the server merged. Only with
    // the numbered order, so that an older workstation never gets fields it would store in clear.
    const merged = sinceSeq !== undefined && c.req.query('merged') === '1'

    const limitParsed = validatePullLimit(c.req.query('limit'))
    if (!limitParsed.ok) {
      return validationProblem(c, limitParsed.errors)
    }
    const limit = limitParsed.value ?? SYNC_LIMITS.defaultPullLimit

    const numbered =
      sinceSeq === undefined
        ? null
        : await pullEntityRowsBySeq(pool, auth.siteId, entityType, sinceSeq, limit)
    const stamped = numbered
      ? null
      : await pullEntityRows(pool, auth.siteId, entityType, sinceHlc, limit)
    const rows: { id: string; payload: Record<string, unknown> }[] = numbered ?? stamped ?? []

    let entities: Record<string, unknown>[]
    try {
      // The server stores the FULL payload. A workstation that asks for it (`merged`) gets the
      // record as merged, and seals it itself (ADR 0007). One that does not reads `enc`: it gets
      // clearKeys + `enc`, and would store anything more in clear.
      // Patient identity rejoins from the vault (or is withheld) per role.
      // Partial profiles drop `enc` inside `projectPatientForAccess` — otherwise hydrate would
      // restore every stripped field from the workstation seal.
      const decrypted = decryptEntityPayloads(
        auth.siteId,
        rows.map((r) => r.payload),
      )
      const maySensitive = mayReadSensitiveClinical(auth.role, revoke)
      if (entityType === 'Patient') {
        const access = patientAccessForRole(auth.role, revoke)
        const projected = await withTenant(pool, auth.siteId, (client) =>
          projectPatientsForCaller(
            client,
            auth.siteId,
            rows.map((r, i) => ({ id: r.id, payload: decrypted[i] })),
            access,
          ),
        )
        entities = projected.map((payload) =>
          merged ? mergedRecordForPull(entityType, payload) : stripSealedCleartext(entityType, payload),
        )
      } else {
        // Sensitive visits stay on the wire as clear-key stubs without `enc` when
        // the role lacks clinical:read:sensitive — omitting them would advance pull cursors past
        // rows the workstation must still know exist. The same rule covers every row that
        // names such an encounter (observation, prescription, attachment, …).
        const sensitiveEncounterIds = maySensitive
          ? new Set<string>()
          : await withTenant(pool, auth.siteId, (client) =>
              loadSensitiveEncounterIds(client, auth.siteId, requirePayloadKeyring()),
            )
        entities = decrypted.map((payload) =>
          projectPulledPayload(entityType, payload, { maySensitive, sensitiveEncounterIds, merged }),
        )
      }
    } catch (err) {
      // The identity and sensitive-visit reads above can lose the database: the records are intact.
      if (isDatabaseUnavailable(err)) throw err
      // Entity type only — never the row: it is exactly the PHI we failed to protect.
      log('error', 'entity_decrypt_failed', { entityType, error: errorName(err), code: errorCode(err) })
      return problem(c, 'sync.entity_unreadable')
    }
    if (numbered) {
      return c.json({
        entities,
        changeSeqs: Object.fromEntries(numbered.map((r) => [r.id, Number(r.change_seq)])),
        nextSinceSeq: numbered.length === limit ? Number(numbered.at(-1)?.change_seq) : undefined,
        merged: merged || undefined,
      })
    }
    const nextSinceHlc = stamped?.length === limit ? stamped.at(-1)?.updated_at_hlc : undefined

    return c.json({ entities, nextSinceHlc })
  })

  /**
   * Erasure feed: entities erased server-side, so every workstation can drop its local
   * copy. Cursor is the `seq` BIGSERIAL — an integer that only grows and depends on no clock.
   *
   * NO role check, deliberately. Every other pull route gates on `canReadEntityWithRevokes`, because it serves
   * PHI; this one serves the ORDER TO DESTROY PHI. A device the RBAC would refuse still holds the
   * data locally, so refusing it here would leave the record exactly where the subject asked it not
   * to be. The response carries ids and kinds — no payload, nothing to read.
   */
  authed.get('/purges', async (c) => {
    const auth = getAuth(c)
    const limitParsed = validatePullLimit(c.req.query('limit'))
    if (!limitParsed.ok) return validationProblem(c, limitParsed.errors)
    const limit = limitParsed.value ?? SYNC_LIMITS.defaultPullLimit

    const sinceParsed = parsePurgeSince(c.req.query('since'))
    if (!sinceParsed.ok) {
      return validationProblem(c, [{ field: 'since', code: 'validation.invalid_type' }])
    }

    const page = await purgeFeedPage(pool, auth.siteId, sinceParsed.value, limit)
    return c.json({ ...page, serverTime: new Date().toISOString() } satisfies PurgeFeedPage)
  })
}
