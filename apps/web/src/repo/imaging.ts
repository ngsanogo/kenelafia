import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  ImagingModality,
  ImagingOrder,
  ReportSignature,
  ResultAcknowledgement,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import { actorName, sealContent, verifySeal } from './documentSeal'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import { mergedAliasIds } from './patients'
import { clearableText } from '@/core/clearableField'

/**
 * Imaging: request an exam, mark images acquired, sign a structured radiology report. Writes are
 * RBAC-guarded then delegated to the sealed repository; list functions read the cleartext index
 * and re-hydrate, since `indication`, the report and its signature live inside the encrypted
 * envelope (`sealOptions.ts` keeps only patientId/status/orderedAt in cleartext). Acquired images
 * ride the existing encrypted attachment chain (`AttachmentCategory` `'imaging'`), not this
 * record. DICOM/PACS integration is out of scope here.
 */

class ImagingOrderClosedError extends Error {
  readonly code = 'IMAGING_ORDER_CLOSED'
  constructor(readonly orderId: string) {
    super(`Imaging order ${orderId} is cancelled — no further action.`)
    this.name = 'ImagingOrderClosedError'
  }
}

export class ImagingReportEmptyError extends Error {
  readonly code = 'IMAGING_REPORT_EMPTY'
  constructor() {
    super('An imaging report cannot be signed with an empty conclusion.')
    this.name = 'ImagingReportEmptyError'
  }
}

export class ImagingReportImmutableError extends Error {
  readonly code = 'IMAGING_REPORT_IMMUTABLE'
  constructor(readonly orderId: string) {
    super(
      `Imaging order ${orderId} already has a signed report (cancel is refused; a signed document stands).`,
    )
    this.name = 'ImagingReportImmutableError'
  }
}

export class ImagingReportNotSignedError extends Error {
  readonly code = 'IMAGING_REPORT_NOT_SIGNED'
  constructor(readonly orderId: string) {
    super(`Imaging order ${orderId} has no signed report to read.`)
    this.name = 'ImagingReportNotSignedError'
  }
}

export interface OrderImagingInput {
  patientId: string
  modality: ImagingModality
  /** Clinical indication (reason for the exam). Required — an imaging request without one isn't one. */
  indication: string
  bodySite?: string
  encounterId?: string
  notes?: string
  orderedAt?: string
}

/** Creates an imaging request (status `requested`). Guarded by `imaging:write`. */
export async function orderImaging(
  _db: KenelafiaDB,
  repos: Repositories,
  input: OrderImagingInput,
  ctx: WriteContext,
): Promise<ImagingOrder> {
  assertPermissionForContext(ctx, 'imaging:write')
  return repos.imagingOrders.create(
    {
      patientId: input.patientId,
      orderedAt: input.orderedAt ?? nowIso(),
      status: 'requested',
      modality: input.modality,
      indication: input.indication,
      bodySite: input.bodySite,
      practitionerId: ctx.userId,
      encounterId: input.encounterId,
      notes: input.notes,
    },
    ctx,
  )
}

/**
 * Marks the images as acquired (status `requested` → `acquired`). The images themselves are attached
 * via the attachment chain; this only records that the exam has been performed and awaits reporting.
 * Idempotent past acquisition; refused on a cancelled order.
 */
export async function markImagesAcquired(
  _db: KenelafiaDB,
  repos: Repositories,
  orderId: string,
  ctx: WriteContext,
): Promise<ImagingOrder> {
  assertPermissionForContext(ctx, 'imaging:write')
  const order = await repos.imagingOrders.get(orderId)
  if (!order) throw new EntityNotFoundError('ImagingOrder', orderId)
  if (order.status === 'cancelled') throw new ImagingOrderClosedError(orderId)
  if (order.status !== 'requested') return order
  return repos.imagingOrders.update(orderId, { status: 'acquired' }, ctx)
}

export interface ImagingReportInput {
  /** Structured findings (optional). */
  findings?: string
  /** Conclusion / impression (required — a report cannot be signed empty). */
  conclusion: string
}

/**
 * Writes and signs the radiology report (→ `reported`). Guarded by `imaging:report` (senior/
 * physician band, same as `report:cosign`), separating ordering (`imaging:write`) from
 * interpreting. The signature is the same nominative integrity seal as a signed `ClinicalReport`
 * (who/when + SHA-256 of the content), so imaging reports follow the same signing circuit as every
 * other report. Refuses an empty conclusion and a cancelled order; a re-report re-signs the new
 * content.
 */
export async function recordImagingReport(
  _db: KenelafiaDB,
  repos: Repositories,
  orderId: string,
  input: ImagingReportInput,
  ctx: WriteContext,
): Promise<ImagingOrder> {
  assertPermissionForContext(ctx, 'imaging:report')
  const order = await repos.imagingOrders.get(orderId)
  if (!order) throw new EntityNotFoundError('ImagingOrder', orderId)
  if (order.status === 'cancelled') throw new ImagingOrderClosedError(orderId)
  const conclusion = input.conclusion.trim()
  if (conclusion.length === 0) throw new ImagingReportEmptyError()
  // Seal always commits the trimmed findings ('' when absent). The stored field must follow:
  // `undefined` would be stripped and leave a prior report's findings in place — seal and row
  // would disagree, and verifyImagingReport would fail-closed on every clear (§7 integrity).
  const findings = input.findings?.trim() ?? ''
  const reportFindings = clearableText(findings, order.reportFindings)
  // Built by the shared `documentSeal.ts` primitive, so this security primitive has one
  // implementation rather than separate copies here, in `clinicalReport.ts` and in
  // `certificateSeal.ts` that could drift apart.
  const reportSignature: ReportSignature = await sealContent(repos, ctx, {
    modality: order.modality,
    indication: order.indication,
    bodySite: order.bodySite ?? null,
    findings,
    conclusion,
  })
  return repos.imagingOrders.update(
    orderId,
    {
      status: 'reported',
      ...(reportFindings !== undefined ? { reportFindings } : {}),
      reportConclusion: conclusion,
      reportSignature,
    },
    ctx,
  )
}

/**
 * The fields the imaging report signature commits to — must mirror what `recordImagingReport`
 * seals (`findings` defaults to `''` when absent). Kept beside the signing so the two projections
 * cannot silently drift.
 */
function signableImagingReport(order: ImagingOrder): Record<string, unknown> {
  return {
    modality: order.modality,
    indication: order.indication,
    bodySite: order.bodySite ?? null,
    findings: order.reportFindings ?? '',
    conclusion: order.reportConclusion ?? '',
  }
}

/**
 * True if the report text still matches the seal stamped at signing (§7).
 *
 * `reportConclusion`/`reportFindings` are sealed, not clearKeys, so a DEK-holding insider can
 * rewrite them inside `enc` without the server noticing; this hash recomputation is the only thing
 * that then distinguishes an authentic report from a forged one on screen — the same check
 * prescriptions, clinical reports and certificates go through before being shown as signed.
 */
export async function verifyImagingReport(order: ImagingOrder): Promise<boolean> {
  return verifySeal(order.reportSignature, signableImagingReport(order))
}

/**
 * True while a signed report waits for its prescriber to read it: signed by someone else, and not
 * read in the version signed now. A prescriber who reports their own exam has read it; a report
 * signed again over new content is unread again, whoever had read the old one.
 */
export function imagingReportAwaitsReading(order: ImagingOrder): boolean {
  const sig = order.reportSignature
  if (order.status !== 'reported' || !sig || !order.practitionerId) return false
  if (sig.signatoryId === order.practitionerId) return false
  return order.reportAcknowledgement?.contentHash !== sig.contentHash
}

/**
 * Records that the signed report was read, by whoever reads it: the prescriber, or a colleague
 * who takes over their results. Tied to the signed version, so a later correction is read again.
 * Guarded by `imaging:write`, the same band that orders the exam.
 */
export async function acknowledgeImagingReport(
  _db: KenelafiaDB,
  repos: Repositories,
  orderId: string,
  ctx: WriteContext,
): Promise<ImagingOrder> {
  assertPermissionForContext(ctx, 'imaging:write')
  const order = await repos.imagingOrders.get(orderId)
  if (!order) throw new EntityNotFoundError('ImagingOrder', orderId)
  const sig = order.reportSignature
  if (order.status !== 'reported' || !sig) throw new ImagingReportNotSignedError(orderId)
  if (order.reportAcknowledgement?.contentHash === sig.contentHash) return order
  const reportAcknowledgement: ResultAcknowledgement = {
    userId: ctx.userId,
    userName: await actorName(repos, ctx),
    at: nowIso(),
    contentHash: sig.contentHash,
  }
  return repos.imagingOrders.update(orderId, { reportAcknowledgement }, ctx)
}

/**
 * The signed reports of exams this person ordered that they have not read yet, the longest waiting
 * first. Every reported row is decrypted to read its prescriber, as the module's recent list does.
 */
export async function listImagingReportsToRead(
  db: KenelafiaDB,
  repos: Repositories,
  practitionerId: string,
): Promise<ImagingOrder[]> {
  const rows = await db.imagingOrders.where('[del+status]').equals([0, 'reported']).toArray()
  return (await hydrateAll(repos, rows))
    .filter((o) => o.practitionerId === practitionerId && imagingReportAwaitsReading(o))
    .sort((a, b) => {
      const x = a.reportSignature?.signedAt ?? ''
      const y = b.reportSignature?.signedAt ?? ''
      return x < y ? -1 : x > y ? 1 : 0
    })
}

/** Cancels a request (status `cancelled`). Refused once a report is signed — a signed document stands. */
export async function cancelImagingOrder(
  _db: KenelafiaDB,
  repos: Repositories,
  orderId: string,
  ctx: WriteContext,
): Promise<ImagingOrder> {
  assertPermissionForContext(ctx, 'imaging:write')
  const order = await repos.imagingOrders.get(orderId)
  if (!order) throw new EntityNotFoundError('ImagingOrder', orderId)
  if (order.status === 'reported') throw new ImagingReportImmutableError(orderId)
  return repos.imagingOrders.update(orderId, { status: 'cancelled' }, ctx)
}

/**
 * Hydrates rows read from a Dexie index — essential here: only patientId/status/orderedAt are
 * cleartext, the indication and report live inside the encrypted envelope. Select on the cleartext
 * index, then decrypt.
 */
async function hydrateAll(repos: Repositories, rows: readonly ImagingOrder[]): Promise<ImagingOrder[]> {
  const full = await repos.imagingOrders.hydrateRows(rows)
  return full.filter((o): o is ImagingOrder => o != null)
}

/** Orders awaiting a report (requested / acquired), oldest first. */
export async function listPendingImagingOrders(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<ImagingOrder[]> {
  const [requested, acquired] = await Promise.all([
    db.imagingOrders.where('[del+status]').equals([0, 'requested']).toArray(),
    db.imagingOrders.where('[del+status]').equals([0, 'acquired']).toArray(),
  ])
  return (await hydrateAll(repos, [...requested, ...acquired])).sort((a, b) =>
    a.orderedAt < b.orderedAt ? -1 : a.orderedAt > b.orderedAt ? 1 : 0,
  )
}

/** Recently reported orders, most recent first. */
export async function listRecentReportedImagingOrders(
  db: KenelafiaDB,
  repos: Repositories,
  limit = 10,
): Promise<ImagingOrder[]> {
  const rows = await db.imagingOrders.where('[del+status]').equals([0, 'reported']).toArray()
  return (await hydrateAll(repos, rows))
    .sort((a, b) => (a.orderedAt < b.orderedAt ? 1 : -1))
    .slice(0, limit)
}

/** Imaging history for a patient (merged aliases included), most recent first. */
export async function listPatientImagingOrders(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<ImagingOrder[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.imagingOrders.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort((a, b) => (a.orderedAt < b.orderedAt ? 1 : -1))
}
