/**
 * Offboarding purge: a facility that was offboarded long enough ago has its patients' data REMOVED
 * from the shared database, not merely hidden.
 *
 * `DELETE /platform/sites/:id` is soft — it flips `status` to 'deleted', stamps `offboarded_at`, and
 * removes the devices, but the patients' records, imaging bytes and access journal stay in the
 * shared, RLS-isolated database with no path to erasure. This module is the missing path: once
 * `now() - offboarded_at` exceeds `SITE_OFFBOARDING_RETENTION_DAYS` (a grace + legal-retention
 * window), a background sweep removes the tenant's PHI and marks the site `purged_at`.
 *
 * The window is a required argument obtained from `retentionAuthorization.ts`, which refuses rather
 * than defaults: destroying a facility's entire record on a number nobody ratified, while
 * `docs/compliance/retention-policy.md` records the legal minimum as `TODO (legal)`, is the one
 * failure mode this module must never reproduce.
 *
 * WHAT IS REMOVED, AND WHAT IS DELIBERATELY KEPT.
 *   - `entities` (the sealed patient records), the identity vault (`identity.patient_identity`, which
 *     holds every patient's name and contacts OUTSIDE `entities`) and `attachment_objects` (+ their
 *     bytes in the object store) ARE removed. That is the PHI the issue is about. So are the
 *     facility's warehouse rows: its `ops_extract.entities` snapshot, its `omop_<site>` analytic
 *     schema and that schema's reader role (`ops_extract.forget_site`).
 *   - `access_audit` is NOT removed here. It records who read which chart, and the schema forbids
 *     the application role from deleting rows younger than a 90-day floor — the blast radius of a
 *     compromised role, not a retention choice. Once `entities` are gone its `target_id`s are opaque
 *     UUIDs that resolve to nothing, and the existing access-audit sweep reaps them under their own
 *     window (it still reaches this site — the `sites` row is retained). Deleting it here would both
 *     violate the floor and silently no-op the recent rows, reporting a completeness we did not have.
 *   - `entity_purges` is NOT removed (the app role has no DELETE grant; it holds only entity ids, no
 *     PHI, and its foreign key to the retained `sites` row stays valid).
 *   - The `sites` row itself is KEPT as the audit anchor, alongside a `site.purge` entry in
 *     `platform_audit_log`, so the fact that a facility existed and was erased stays reconstructible.
 *
 * WHY AN UNBOUNDED `DELETE … WHERE site_id = $1` AND NOT THE KEYSET WALK. That walk exists
 * because per-subject erasure must DECRYPT each row to decide whether it belongs to the subject.
 * Here there is no per-row decision: the whole tenant goes. A plain unbounded DELETE removes every
 * matching row with no cap to truncate — it is strictly more complete than a paged walk, not less.
 */
import type pg from 'pg'
import { withTenant, withTransaction } from '../db/db.js'
import { writePlatformAudit } from '../platform/audit.js'
import { objectStorageEnabled } from '../storage/config.js'
import { siteAttachmentsPrefix, siteVerificationPrefix } from '@kenelafia/api-contract'
import { deleteAttachmentObjectsUnder, listAttachmentObjectsUnder } from '../storage/s3.js'
import { countPatientIdentity, deleteAllPatientIdentity } from '../crypto/identityVault.js'
import { isPlaceholderLegalBasis } from './retentionAuthorization.js'
import { errorName, log } from '../runtime/observability.js'

export interface SiteOffboardingPurgeResult {
  /** Entity rows removed (the sealed patient records). */
  entities: number
  /** Identity-vault rows removed (the identity half of every Patient). */
  identityRows: number
  /** `attachment_objects` metadata rows removed. */
  attachmentRows: number
  /** Attachment object bytes deleted from the store. */
  attachmentObjectsPurged: number
  /** Bytes the store was asked to delete and refused (tried, failed). */
  attachmentObjectsFailed: number
  /** Bytes never attempted because the object store was unusable (config absent / boot latch). */
  attachmentObjectsUnreachable: number
}

/**
 * Raised when a site's attachment bytes could not all be confirmed erased, so the purge stopped
 * BEFORE deleting any database row or marking the site purged.
 *
 * Fail-closed: an imaging half that survives is exactly what offboarding must destroy, and marking
 * the site `purged_at` while an X-ray is still on disk would be the false green this product exists
 * to avoid. Because nothing has been deleted yet, the next sweep re-reads the same rows and retries
 * — the operation is idempotent, so a transient store outage self-heals.
 */
export class SiteOffboardingIncompleteError extends Error {
  constructor(
    readonly siteId: string,
    readonly failed: number,
    readonly unreachable: number,
  ) {
    super(
      `site offboarding purge incomplete: ${failed} attachment object(s) refused, ` +
        `${unreachable} unreachable — nothing deleted, will retry`,
    )
    this.name = 'SiteOffboardingIncompleteError'
  }
}

/** How many attachment registrations the site still has — what an unusable store leaves unerased. */
async function countAttachmentRows(pool: pg.Pool, siteId: string): Promise<number> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM attachment_objects WHERE site_id = $1',
      [siteId],
    ),
  )
  return Number(rows[0]?.n ?? 0)
}

/**
 * Remove one offboarded site's PHI. Erases attachment bytes FIRST (fail-closed if any cannot be
 * confirmed gone), then deletes `attachment_objects` and `entities` in a single tenant transaction,
 * then marks `sites.purged_at` and journals `site.purge`.
 *
 * Ordering matters: bytes → rows → mark. A crash after the row delete but before the mark leaves the
 * site un-marked, so the next sweep re-runs and completes the marking against an already-empty
 * tenant — safe. Marking first, then crashing, would strand PHI under a "purged" flag — the one
 * ordering that must never happen.
 */
export async function purgeOffboardedSite(
  pool: pg.Pool,
  siteId: string,
): Promise<SiteOffboardingPurgeResult> {
  let attachmentObjectsPurged = 0
  let attachmentObjectsFailed = 0
  let attachmentObjectsUnreachable = 0
  if (!objectStorageEnabled()) {
    // The store is down or refused encryption at boot: we cannot even attempt the delete. Counting
    // the registrations as "unreachable" (not "failed") keeps the distinction the erasure API also
    // makes — and either way the throw below stops the purge.
    attachmentObjectsUnreachable = await countAttachmentRows(pool, siteId)
  } else {
    // The whole site's attachment prefix, not the keys its rows name: an upload that was
    // never completed, or one that landed after its registration was erased, has no row at all and
    // is still this facility's patients' bytes.
    const outcome = await deleteAttachmentObjectsUnder(siteAttachmentsPrefix(siteId))
    attachmentObjectsPurged = outcome.deleted
    if (!outcome.ok) {
      // At least one, whatever the count says: a listing that never answered reports how many it
      // could not delete as "unknown", and `ok: false` must stop the purge on its own (fail-closed).
      attachmentObjectsFailed = Math.max(outcome.failed, 1)
      // Code-only: the throw below already stops the offboarding, but the operator needs to
      // know whether the store timed out, refused, or was unreachable.
      log('warn', 'site_offboarding_object_delete_failed', { reason: outcome.reason })
    }
    // Facility KYC scans under <site>/verification/ — same fail-closed rule.
    const verification = await deleteAttachmentObjectsUnder(siteVerificationPrefix(siteId))
    attachmentObjectsPurged += verification.deleted
    if (!verification.ok) {
      attachmentObjectsFailed = Math.max(attachmentObjectsFailed, verification.failed, 1)
      log('warn', 'site_offboarding_verification_delete_failed', { reason: verification.reason })
    }
  }

  if (attachmentObjectsFailed > 0 || attachmentObjectsUnreachable > 0) {
    throw new SiteOffboardingIncompleteError(
      siteId,
      attachmentObjectsFailed,
      attachmentObjectsUnreachable,
    )
  }

  const { attachmentRows, entities, identityRows } = await withTenant(pool, siteId, async (client) => {
    // `attachment_objects` before `entities` is not required (no FK links them), but keeps the two
    // deletes reading in the same order as the byte-erase above.
    const a = await client.query('DELETE FROM attachment_objects WHERE site_id = $1', [siteId])
    await client.query('DELETE FROM site_verification_documents WHERE site_id = $1', [siteId])
    // The wraps of the facility's data key go with the records they opened.
    await client.query('DELETE FROM facility_key_vaults WHERE site_id = $1', [siteId])
    // Online bookings carry the identity a patient typed on the public page, and the
    // changes patients asked for name their appointments.
    await client.query('DELETE FROM online_bookings WHERE site_id = $1', [siteId])
    await client.query('DELETE FROM patient_actions WHERE site_id = $1', [siteId])
    // Its messages, their numbers and credit, and the numbers that opted out.
    await client.query('DELETE FROM sms_messages WHERE site_id = $1', [siteId])
    await client.query('DELETE FROM sms_credit_ledger WHERE site_id = $1', [siteId])
    await client.query('DELETE FROM phone_rules WHERE site_id = $1', [siteId])
    const e = await client.query('DELETE FROM entities WHERE site_id = $1', [siteId])
    // The vault is NOT reached by the `sites` row (it is kept as the audit anchor), so without this
    // line every patient's name and contacts would outlive the purge.
    const identityRows = await deleteAllPatientIdentity(client, siteId)
    return { attachmentRows: a.rowCount ?? 0, entities: e.rowCount ?? 0, identityRows }
  })

  // `sites` is not tenant-scoped and the app role holds only SELECT on it, so the
  // mark + journal run as the login role via `withTransaction`, not `withTenant`.
  await withTransaction(pool, async (client) => {
    // The warehouse copy goes with the records: the landing rows, the `omop_<site>`
    // analytic schema and its reader role. Owner-only — the tenant role holds no grant there — and
    // before the mark, so a failure leaves the site unmarked and the next sweep retries.
    await client.query('SELECT ops_extract.forget_site($1)', [siteId])
    // The patients' manage links are control plane, outside the tenant purge above.
    await client.query('DELETE FROM manage_links WHERE site_id = $1', [siteId])
    await client.query('UPDATE sites SET purged_at = now() WHERE id = $1', [siteId])
    await writePlatformAudit(client, null, 'site.purge', siteId, {
      entities,
      identityRows,
      attachmentRows,
      attachmentObjectsPurged,
    })
  })

  log('info', 'site_offboarding_purged', { site: siteId, entities, identityRows, attachmentRows })
  return {
    entities,
    identityRows,
    attachmentRows,
    attachmentObjectsPurged,
    attachmentObjectsFailed,
    attachmentObjectsUnreachable,
  }
}

/**
 * Sites past the offboarding retention window whose PHI has not yet been purged.
 *
 * `offboarded_at IS NOT NULL` is redundant with `status = 'deleted'` in normal operation (the
 * DELETE stamps both), but stated explicitly so a hand-edited row with a null date can never satisfy
 * `offboarded_at < cutoff` by way of a NULL comparison and be purged without a window.
 */
export async function listPurgeableSites(
  pool: pg.Pool,
  now: Date,
  retentionDays: number,
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000)
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM sites
     WHERE status = 'deleted'
       AND offboarded_at IS NOT NULL
       AND offboarded_at < $1
       AND purged_at IS NULL
     ORDER BY id`,
    [cutoff],
  )
  return rows.map((r) => r.id)
}

/**
 * Purge every site past its offboarding window, tolerating a failure on one of them.
 *
 * Mirrors `forEachSite`: one site whose purge throws (an unreachable object store, a corrupt row)
 * must not stop the others, but the job is NOT a success while any failed — it re-throws at the end
 * so `last_success_at` keeps ageing and the registry shows the gap, exactly as an incomplete
 * tombstone sweep does. Returns the number of entity rows removed across all sites.
 *
 * `retentionDays` is a REQUIRED argument: the caller must obtain the window from
 * `retentionPurgeAuthorization`, which REFUSES rather than defaults, so there is no code path that
 * destroys a facility — its records, imaging bytes and access journal — on a number nobody chose.
 * Required rather than optional-with-a-default for exactly that reason: an omission must not compile.
 */
export async function sweepOffboardedSites(
  pool: pg.Pool,
  now: Date,
  retentionDays: number,
): Promise<number> {
  let entitiesPurged = 0
  const failed: string[] = []
  for (const siteId of await listPurgeableSites(pool, now, retentionDays)) {
    try {
      const result = await purgeOffboardedSite(pool, siteId)
      entitiesPurged += result.entities
    } catch (err) {
      failed.push(siteId)
      log('warn', 'background_job_site_failed', {
        job: 'offboarded-site-purge',
        site: siteId,
        error: errorName(err),
      })
    }
  }
  if (failed.length > 0) {
    throw new Error(`offboarded-site-purge failed on ${failed.length} site(s)`)
  }
  return entitiesPurged
}

/** What one facility still holds — the proof a purge reports instead of a bare "ok". */
interface SitePurgeProof {
  entities: number
  identityRows: number
  attachmentRows: number
  verificationRows: number
  /** Objects still listed under the site's attachment and verification prefixes; `null` = not listable. */
  attachmentObjects: number | null
  /** True only when every figure is zero AND the object store was actually listed. */
  clean: boolean
}

/**
 * Count what a facility still holds in the database and the object store.
 *
 * Fail-closed: a store that cannot be listed leaves `attachmentObjects` null and `clean` false — "I
 * could not look" is not proof of absence. Every database count runs under that facility's tenant
 * context, so another facility's rows can neither inflate nor hide in the figures.
 */
export async function proveSitePurged(pool: pg.Pool, siteId: string): Promise<SitePurgeProof> {
  const counts = await withTenant(pool, siteId, async (client) => {
    const n = async (sql: string): Promise<number> =>
      Number((await client.query<{ n: string }>(sql, [siteId])).rows[0]?.n ?? 0)
    return {
      entities: await n('SELECT count(*)::text AS n FROM entities WHERE site_id = $1'),
      attachmentRows: await n('SELECT count(*)::text AS n FROM attachment_objects WHERE site_id = $1'),
      verificationRows: await n(
        'SELECT count(*)::text AS n FROM site_verification_documents WHERE site_id = $1',
      ),
      identityRows: await countPatientIdentity(client, siteId),
    }
  })
  let attachmentObjects: number | null = null
  if (objectStorageEnabled()) {
    const attachments = await listAttachmentObjectsUnder(siteAttachmentsPrefix(siteId))
    const verification = await listAttachmentObjectsUnder(siteVerificationPrefix(siteId))
    if (attachments.ok && verification.ok) {
      attachmentObjects = attachments.objects.length + verification.objects.length
    }
  }
  const clean =
    attachmentObjects === 0 &&
    counts.entities === 0 &&
    counts.identityRows === 0 &&
    counts.attachmentRows === 0 &&
    counts.verificationRows === 0
  return { ...counts, attachmentObjects, clean }
}

type OnDemandPurgeRefusal =
  'site.not_found' | 'site.not_offboarded' | 'legal_basis_missing' | 'confirmation_mismatch'

/**
 * Purge ONE offboarded facility now, at an operator's explicit instruction, and return the proof.
 *
 * This is the on-demand twin of the timed sweep: the sweep needs a ratified retention window;
 * this path is a named human act, so it needs instead (1) the facility already
 * offboarded — never an active one, (2) the facility id typed a second time as confirmation, and
 * (3) a recorded legal basis that is not a pasted placeholder. All three refuse before any byte is
 * touched. The `site.purge` platform-audit entry written by {@link purgeOffboardedSite} carries the
 * counts; the basis is journaled beside it.
 */
export async function purgeSiteOnDemand(
  pool: pg.Pool,
  siteId: string,
  args: { confirmSiteId: string; legalBasis: string; operatorId?: string | null },
): Promise<
  | { ok: true; result: SiteOffboardingPurgeResult; proof: SitePurgeProof }
  | { ok: false; refusal: OnDemandPurgeRefusal }
> {
  if (args.confirmSiteId !== siteId) return { ok: false, refusal: 'confirmation_mismatch' }
  if (isPlaceholderLegalBasis(args.legalBasis)) return { ok: false, refusal: 'legal_basis_missing' }
  const { rows } = await pool.query<{ status: string }>('SELECT status FROM sites WHERE id = $1', [
    siteId,
  ])
  if (rows.length === 0) return { ok: false, refusal: 'site.not_found' }
  if (rows[0]?.status !== 'deleted') return { ok: false, refusal: 'site.not_offboarded' }

  const result = await purgeOffboardedSite(pool, siteId)
  const proof = await proveSitePurged(pool, siteId)
  await withTransaction(pool, (client) =>
    writePlatformAudit(client, args.operatorId ?? null, 'site.purge_on_demand', siteId, {
      legalBasis: args.legalBasis.trim(),
      clean: proof.clean,
    }),
  )
  return { ok: true, result, proof }
}
