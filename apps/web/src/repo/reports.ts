import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { ClinicalReport, ClinicalReportPurpose, ReportSignature } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import { mergedAliasIds } from './patients'
import { actorName } from './documentSeal'
import { reportContentHash, signableContentOf } from '@/reports/clinicalReport'

/**
 * Signed clinical reports: `createReportDraft` → `updateReportDraft` (while draft) →
 * `finalizeReport` (author signature, becomes `final` and immutable) → `coSignReport` (optional
 * senior review). A correction goes through `amendReport`, a new draft that `supersedes` the
 * finalized report — never overwrite.
 *
 * After finalization, only `coSignReport` may write, and only `coSignature`: every other write on
 * a signed report must go through this module. `narrative` is the clinician's prose, frozen and
 * signed as entered — this module makes no clinical assertion of its own (not a §7 stop point).
 */

/** Default title (FR, matches catalog language) when caller provides none. */
export const DEFAULT_REPORT_TITLE = 'Compte-rendu de consultation'

/** Sanitized title: empty/whitespace falls back to default (never an "untitled" report). */
function normalizeTitle(raw: string | undefined): string {
  const trimmed = raw?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_REPORT_TITLE
}

export class EmptyReportError extends Error {
  readonly code = 'EMPTY_REPORT'
  constructor() {
    super('A report cannot be signed with an empty conclusion (empty narrative).')
    this.name = 'EmptyReportError'
  }
}

export class MissingRecipientError extends Error {
  readonly code = 'REPORT_NO_RECIPIENT'
  constructor() {
    super('A letter cannot be signed without its recipient.')
    this.name = 'MissingRecipientError'
  }
}

/** A referral or a counter-referral: a letter, which is addressed to someone. */
export function isLetter(report: Pick<ClinicalReport, 'purpose'>): boolean {
  return report.purpose === 'referral' || report.purpose === 'counter-referral'
}

/** A recipient worth storing: trimmed, and nothing at all rather than a blank. */
function normalizeRecipient(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  return trimmed ? trimmed : undefined
}

export class ReportNotDraftError extends Error {
  readonly code = 'REPORT_NOT_DRAFT'
  constructor(readonly reportId: string) {
    super(`Report ${reportId} already finalized: a signed document is immutable (create an amendment).`)
    this.name = 'ReportNotDraftError'
  }
}

export class ReportNotFinalError extends Error {
  readonly code = 'REPORT_NOT_FINAL'
  constructor(readonly reportId: string) {
    super(`Report ${reportId} not finalized: action reserved for a signed report.`)
    this.name = 'ReportNotFinalError'
  }
}

export class ReportAlreadyCoSignedError extends Error {
  readonly code = 'REPORT_ALREADY_COSIGNED'
  constructor(readonly reportId: string) {
    super(`Report ${reportId} already co-signed.`)
    this.name = 'ReportAlreadyCoSignedError'
  }
}

export class SelfCoSignError extends Error {
  readonly code = 'REPORT_SELF_COSIGN'
  constructor(readonly reportId: string) {
    super(`Co-signature must come from a practitioner other than the author (report ${reportId}).`)
    this.name = 'SelfCoSignError'
  }
}

export class ReportAlreadyAmendedError extends Error {
  readonly code = 'REPORT_ALREADY_AMENDED'
  constructor(readonly reportId: string) {
    super(`Report ${reportId} already replaced by an amendment: edit the latest version.`)
    this.name = 'ReportAlreadyAmendedError'
  }
}

export interface CreateReportDraftInput {
  patientId: string
  /** Documented encounter (optional — report without encounter allowed). */
  encounterId?: string
  /** Title (default: {@link DEFAULT_REPORT_TITLE}). UI passes i18n label. */
  title?: string
  narrative?: string
  /** Absent: a consultation report. A letter's purpose is fixed here, at creation. */
  purpose?: ClinicalReportPurpose
  recipient?: string
}

/** Creates a report in DRAFT (`draft`). Guarded by `report:write`. */
export async function createReportDraft(
  _db: KenelafiaDB,
  repos: Repositories,
  input: CreateReportDraftInput,
  ctx: WriteContext,
): Promise<ClinicalReport> {
  assertPermissionForContext(ctx, 'report:write')
  return repos.reports.create(
    {
      patientId: input.patientId,
      encounterId: input.encounterId,
      authorId: ctx.userId,
      authorName: await actorName(repos, ctx),
      title: normalizeTitle(input.title),
      narrative: input.narrative ?? '',
      ...(input.purpose && input.purpose !== 'consultation' ? { purpose: input.purpose } : {}),
      ...(normalizeRecipient(input.recipient) ? { recipient: normalizeRecipient(input.recipient) } : {}),
      status: 'draft',
    },
    ctx,
  )
}

/**
 * Updates title/narrative/recipient of a DRAFT. Refuses a finalized report (immutable). A blank
 * recipient leaves the stored one: an addressee is replaced, never erased to nothing.
 */
export async function updateReportDraft(
  _db: KenelafiaDB,
  repos: Repositories,
  reportId: string,
  patch: { title?: string; narrative?: string; recipient?: string },
  ctx: WriteContext,
): Promise<ClinicalReport> {
  assertPermissionForContext(ctx, 'report:write')
  const report = await repos.reports.get(reportId)
  if (!report) throw new EntityNotFoundError('ClinicalReport', reportId)
  if (report.status !== 'draft') throw new ReportNotDraftError(reportId)
  const clean: { title?: string; narrative?: string; recipient?: string } = {}
  if (patch.title !== undefined) clean.title = normalizeTitle(patch.title)
  if (patch.narrative !== undefined) clean.narrative = patch.narrative
  const recipient = normalizeRecipient(patch.recipient)
  if (recipient !== undefined) clean.recipient = recipient
  return repos.reports.update(reportId, clean, ctx)
}

export interface FinalizeReportInput {
  /**
   * Frozen structured SNAPSHOT (canonical JSON string) of clinical content (identity + encounter +
   * observations) at signature time. Built by caller (UI) via `buildConsultationReport` +
   * `canonicalJson`. Empty accepted (narrative-only report).
   */
  contentSnapshot?: string
}

/**
 * FINALIZES and SIGNS a report (draft → `final`, IMMUTABLE). Freezes structured snapshot, computes
 * integrity fingerprint (SHA-256 of canonical content) and seals author signature. Refuses empty
 * narrative and already finalized report. Guarded by `report:write`.
 */
export async function finalizeReport(
  _db: KenelafiaDB,
  repos: Repositories,
  reportId: string,
  input: FinalizeReportInput,
  ctx: WriteContext,
): Promise<ClinicalReport> {
  assertPermissionForContext(ctx, 'report:write')
  const report = await repos.reports.get(reportId)
  if (!report) throw new EntityNotFoundError('ClinicalReport', reportId)
  if (report.status !== 'draft') throw new ReportNotDraftError(reportId)
  if (report.narrative.trim().length === 0) throw new EmptyReportError()
  if (isLetter(report) && !normalizeRecipient(report.recipient)) throw new MissingRecipientError()

  const contentSnapshot = input.contentSnapshot ?? ''
  const signedAt = nowIso()
  const contentHash = await reportContentHash(signableContentOf({ ...report, contentSnapshot }))
  const signature: ReportSignature = {
    signatoryId: ctx.userId,
    signatoryName: await actorName(repos, ctx),
    signatoryRole: ctx.role,
    signedAt,
    contentHash,
  }
  return repos.reports.update(
    reportId,
    { status: 'final', contentSnapshot, signature, finalizedAt: signedAt },
    ctx,
  )
}

/**
 * CO-SIGNS a finalized report (senior review). Seals the SAME fingerprint as author signature; alters
 * no signed field. Refuses: non-finalized report, second co-signature, or co-signature by author.
 * Guarded by `report:cosign`.
 */
export async function coSignReport(
  _db: KenelafiaDB,
  repos: Repositories,
  reportId: string,
  ctx: WriteContext,
): Promise<ClinicalReport> {
  assertPermissionForContext(ctx, 'report:cosign')
  const report = await repos.reports.get(reportId)
  if (!report) throw new EntityNotFoundError('ClinicalReport', reportId)
  if (report.status !== 'final' || !report.signature) throw new ReportNotFinalError(reportId)
  if (report.coSignature) throw new ReportAlreadyCoSignedError(reportId)
  if (report.signature.signatoryId === ctx.userId) throw new SelfCoSignError(reportId)

  const coSignature: ReportSignature = {
    signatoryId: ctx.userId,
    signatoryName: await actorName(repos, ctx),
    signatoryRole: ctx.role,
    signedAt: nowIso(),
    contentHash: report.signature.contentHash,
  }
  // `coSignedBy` (clear) mirrors `coSignature.signatoryId` so the server can enforce `report:cosign`
  // on this separation-of-duties act, since the sealed `coSignature` is invisible to it.
  return repos.reports.update(reportId, { coSignature, coSignedBy: coSignature.signatoryId }, ctx)
}

/**
 * AMENDMENT: corrects a finalized report by creating a NEW pre-filled draft that `supersedes` the
 * original (never overwrite). Refuses if original is not finalized or already replaced. Guarded by
 * `report:write`.
 */
export async function amendReport(
  db: KenelafiaDB,
  repos: Repositories,
  reportId: string,
  ctx: WriteContext,
): Promise<ClinicalReport> {
  assertPermissionForContext(ctx, 'report:write')
  const original = await repos.reports.get(reportId)
  if (!original) throw new EntityNotFoundError('ClinicalReport', reportId)
  if (original.status !== 'final') throw new ReportNotFinalError(reportId)
  const existing = await db.clinicalReports.where('supersedes').equals(reportId).first()
  if (existing) throw new ReportAlreadyAmendedError(reportId)

  return repos.reports.create(
    {
      patientId: original.patientId,
      encounterId: original.encounterId,
      authorId: ctx.userId,
      authorName: await actorName(repos, ctx),
      title: original.title,
      narrative: original.narrative,
      ...(original.purpose ? { purpose: original.purpose } : {}),
      ...(original.recipient ? { recipient: original.recipient } : {}),
      status: 'draft',
      supersedes: reportId,
    },
    ctx,
  )
}

/**
 * Newest first. Reads only `updatedAtHlc` (SyncMeta, cleartext on every row), so it orders raw
 * Dexie rows the same way it orders hydrated reports — a listing can cap before decrypting.
 */
function byNewest(a: ClinicalReport, b: ClinicalReport): number {
  return a.updatedAtHlc < b.updatedAtHlc ? 1 : a.updatedAtHlc > b.updatedAtHlc ? -1 : 0
}

/** The newest `limit` raw rows, hydrated — the cap is applied before any decryption. */
async function newestPage(
  repos: Repositories,
  rows: readonly ClinicalReport[],
  limit: number | undefined,
): Promise<ClinicalReport[]> {
  const sorted = [...rows].sort(byNewest)
  return hydrateAll(repos, limit != null ? sorted.slice(0, limit) : sorted)
}

/** True if an amendment replaces this report (another report `supersedes` it). */
export async function isReportSuperseded(db: KenelafiaDB, reportId: string): Promise<boolean> {
  const amendment = await db.clinicalReports.where('supersedes').equals(reportId).first()
  return amendment?.del === 0
}

/**
 * Hydrates rows read straight off a Dexie index — the only way a listing gets its sealed fields.
 * `sealOptions.ts` keeps only the FKs, `status` and `supersedes` cleartext at rest; `title`,
 * `narrative`, `authorName`, `finalizedAt` and `signature` live inside the encrypted envelope, so
 * raw index rows carry none of them. Selection stays on the cleartext index; only decryption is
 * delegated here.
 */
async function hydrateAll(
  repos: Repositories,
  rows: readonly ClinicalReport[],
): Promise<ClinicalReport[]> {
  const full = await repos.reports.hydrateRows(rows)
  return full.filter((r): r is ClinicalReport => r != null)
}

/** Patient reports (merged aliases included), newest first. */
export async function listPatientReports(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<ClinicalReport[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.clinicalReports.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort(byNewest)
}

/** Reports tied to an encounter, newest first. */
export async function listReportsForEncounter(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
): Promise<ClinicalReport[]> {
  const rows = await db.clinicalReports.where('[del+encounterId]').equals([0, encounterId]).toArray()
  return (await hydrateAll(repos, rows)).sort(byNewest)
}

/** Work queue: drafts to finalize (all patients), newest first. Cap before hydrate. */
export async function listDraftReports(
  db: KenelafiaDB,
  repos: Repositories,
  limit?: number,
): Promise<ClinicalReport[]> {
  const rows = await db.clinicalReports.where('[del+status]').equals([0, 'draft']).toArray()
  return newestPage(repos, rows, limit)
}

/** Active draft count for worklist overflow copy (does not hydrate). */
export async function countDraftReports(db: KenelafiaDB): Promise<number> {
  return db.clinicalReports.where('[del+status]').equals([0, 'draft']).count()
}

/** Signed reports (finalized documents table), newest first. Cap before hydrate. */
export async function listFinalReports(
  db: KenelafiaDB,
  repos: Repositories,
  limit?: number,
): Promise<ClinicalReport[]> {
  const rows = await db.clinicalReports.where('[del+status]').equals([0, 'final']).toArray()
  return newestPage(repos, rows, limit)
}
