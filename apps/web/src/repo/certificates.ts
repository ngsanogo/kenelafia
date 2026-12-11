import type { KenelafiaDB } from '@/repo/db/schema'
import { stationSeries, type Repositories } from './repositories'
import { SINGLETON, type DeviceSingleton } from '@kenelafia/domain/identity'
import type {
  CertificateFields,
  CertificateTemplateId,
  MedicalCertificate,
  ReportSignature,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import { mergedAliasIds } from './patients'
import { actorName } from './documentSeal'
import { certificateContentHash, signableCertificateContentOf } from '@/clinical/certificateSeal'
import {
  InvalidCertificateFieldsError,
  validateCertificateFields,
} from '@/clinical/certificateTemplates'

/**
 * Medical certificates — draft → issue (number + integrity seal).
 *
 * Cycle: `createCertificateDraft` → `updateCertificateDraft` (while draft) → `issueCertificate`
 * (allocates C-YY-NNNN, seals signature, becomes immutable). No cosign/amend in v1.
 *
 * Field values are the clinician's choices; this module freezes and signs them faithfully — it
 * produces no clinical assertion. Fitness/sick-leave wording needs §7 validation before production
 * use.
 */

export class CertificateNotDraftError extends Error {
  readonly code = 'CERTIFICATE_NOT_DRAFT'
  constructor(readonly certificateId: string) {
    super(
      `Certificate ${certificateId} already issued: an issued document is immutable (create a new one).`,
    )
    this.name = 'CertificateNotDraftError'
  }
}

export interface CreateCertificateDraftInput {
  patientId: string
  encounterId?: string
  templateId: CertificateTemplateId
  fields: CertificateFields
  notes?: string
}

/** One allocated register number and what is needed to give it back if the issue write fails. */
interface AllocatedCertificateNumber {
  readableId: string
  key: string
  seq: number
}

/**
 * Allocates the next registry number of this workstation's series for the year, `C-26-P02-0001`.
 * The counter lives in the browser: one per facility and year let two workstations
 * issue the same register number, so it runs per workstation series, like invoices and receipts.
 */
export async function allocateCertificateNumber(db: KenelafiaDB, siteId: string): Promise<string> {
  return (await allocateCertificateNumberDetailed(db, siteId)).readableId
}

async function allocateCertificateNumberDetailed(
  db: KenelafiaDB,
  siteId: string,
): Promise<AllocatedCertificateNumber> {
  const yy = Number.parseInt(nowIso().slice(0, 4), 10) % 100
  const device = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  const series = stationSeries(device)
  const key = `certificate:${siteId}:${series}:${yy}`
  // Must be atomic: two clinicians issuing at once on this workstation would otherwise both read the
  // same `next` and mint a duplicate register number, uncaught downstream since `readableId` is
  // deliberately non-unique (schema.ts). Dexie serialises 'rw' transactions sharing a store, as the
  // repository's `allocate` option does for invoices.
  const seq = await db.transaction('rw', db.readableIdCounters, async () => {
    const counter = await db.readableIdCounters.get(key)
    const next = counter?.next ?? 1
    await db.readableIdCounters.put({ key, next: next + 1 })
    return next
  })
  const yyStr = yy.toString().padStart(2, '0')
  const seqStr = seq.toString().padStart(4, '0')
  return { readableId: `C-${yyStr}-${series}-${seqStr}`, key, seq }
}

/**
 * Gives an unused register number back when the issue write failed and nobody else has taken the
 * next one yet. A cut after allocate used to burn the number and leave a gap in the register.
 */
async function releaseCertificateNumber(
  db: KenelafiaDB,
  allocation: AllocatedCertificateNumber,
): Promise<void> {
  await db.transaction('rw', db.readableIdCounters, async () => {
    const counter = await db.readableIdCounters.get(allocation.key)
    if (counter?.next === allocation.seq + 1) {
      await db.readableIdCounters.put({ key: allocation.key, next: allocation.seq })
    }
  })
}

/**
 * Creates a certificate in DRAFT. Guarded by `certificate:write`.
 * Draft fields are stored as typed — completeness is enforced only at {@link issueCertificate}.
 */
export async function createCertificateDraft(
  _db: KenelafiaDB,
  repos: Repositories,
  input: CreateCertificateDraftInput,
  ctx: WriteContext,
): Promise<MedicalCertificate> {
  assertPermissionForContext(ctx, 'certificate:write')
  if (input.fields.templateId !== input.templateId) {
    throw new InvalidCertificateFieldsError('fields.templateId must match certificate.templateId')
  }
  const notes = input.notes?.trim()
  return repos.certificates.create(
    {
      patientId: input.patientId,
      encounterId: input.encounterId,
      templateId: input.templateId,
      authorId: ctx.userId,
      authorName: await actorName(repos, ctx),
      status: 'draft',
      fields: input.fields,
      notes: notes && notes.length > 0 ? notes : undefined,
    },
    ctx,
  )
}

/** Updates fields/notes of a DRAFT. Refuses an issued certificate. Completeness checked at issue. */
export async function updateCertificateDraft(
  _db: KenelafiaDB,
  repos: Repositories,
  certificateId: string,
  patch: { fields?: CertificateFields; notes?: string },
  ctx: WriteContext,
): Promise<MedicalCertificate> {
  assertPermissionForContext(ctx, 'certificate:write')
  const cert = await repos.certificates.get(certificateId)
  if (!cert) throw new EntityNotFoundError('MedicalCertificate', certificateId)
  if (cert.status !== 'draft') throw new CertificateNotDraftError(certificateId)
  const clean: Partial<MedicalCertificate> = {}
  if (patch.fields !== undefined) {
    if (patch.fields.templateId !== cert.templateId) {
      throw new InvalidCertificateFieldsError('fields.templateId must match certificate.templateId')
    }
    clean.fields = patch.fields
  }
  if (patch.notes !== undefined) {
    const notes = patch.notes.trim()
    // Empty string, not undefined: `stripProtected` drops undefined keys, so `undefined` here would
    // be a silent no-op, freezing a stale note into the issued document. '' overwrites it and
    // renders as no-note (PrintCertificate guards on truthy).
    clean.notes = notes.length > 0 ? notes : ''
  }
  return repos.certificates.update(certificateId, clean, ctx)
}

/**
 * ISSUES and SIGNS a certificate (draft → `issued`, IMMUTABLE). Allocates registry number,
 * seals integrity fingerprint. Guarded by `certificate:write`.
 */
export async function issueCertificate(
  db: KenelafiaDB,
  repos: Repositories,
  certificateId: string,
  ctx: WriteContext,
): Promise<MedicalCertificate> {
  assertPermissionForContext(ctx, 'certificate:write')
  const cert = await repos.certificates.get(certificateId)
  if (!cert) throw new EntityNotFoundError('MedicalCertificate', certificateId)
  if (cert.status !== 'draft') throw new CertificateNotDraftError(certificateId)

  // Re-validate at issue so a draft saved before a stricter rule still cannot ship invalid.
  const fields = validateCertificateFields(cert.templateId, cert.fields)
  const allocation = await allocateCertificateNumberDetailed(db, ctx.siteId)
  const { readableId } = allocation
  const signedAt = nowIso()
  // Build the signatory block before hashing so the seal is bound to who signed, not only the
  // medical content. `contentHash` is the hash's output, filled in afterwards and excluded from
  // what gets hashed.
  const signature: ReportSignature = {
    signatoryId: ctx.userId,
    signatoryName: await actorName(repos, ctx),
    signatoryRole: ctx.role,
    signedAt,
    contentHash: '',
  }
  const forHash: MedicalCertificate = { ...cert, fields, readableId, signature }
  signature.contentHash = await certificateContentHash(signableCertificateContentOf(forHash))
  try {
    return await repos.certificates.update(
      certificateId,
      { status: 'issued', fields, readableId, signature, issuedAt: signedAt },
      ctx,
    )
  } catch (err) {
    await releaseCertificateNumber(db, allocation)
    throw err
  }
}

/** Patient chart list — includes certificates of merged aliases (union-at-read). */
export async function listPatientCertificates(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<MedicalCertificate[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.medicalCertificates.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  const full = await repos.certificates.hydrateRows(rows)
  return full
    .filter((c): c is MedicalCertificate => c?.del === 0)
    .sort((a, b) => (b.issuedAt ?? b.updatedAt).localeCompare(a.issuedAt ?? a.updatedAt))
}
