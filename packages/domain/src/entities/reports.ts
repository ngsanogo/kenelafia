import type { SyncMeta } from '../syncMeta'
import type { ReportSignature } from './signature'

// ─────────────────────────────────────────────────────────────────────────────
// Clinical reports — SIGNED clinical document (reports module).
// ─────────────────────────────────────────────────────────────────────────────

/** Report lifecycle: `draft` (editable narrative) → `final` (signed, IMMUTABLE). */
export type ClinicalReportStatus = 'draft' | 'final'

/**
 * What a signed clinical document is for. A `referral` letter sends the patient to another
 * facility or practitioner; a `counter-referral` answers one, back to whoever referred. Absent: a
 * consultation report, as every report written before letters existed.
 */
export type ClinicalReportPurpose = 'consultation' | 'referral' | 'counter-referral'

/**
 * SIGNED consultation REPORT (Reports module, CdC §4 "reports + signature + co-signature"). Draft
 * (`draft`) with editable narrative is FINALIZED (`final`) by author signature: then IMMUTABLE.
 * Correction creates an AMENDMENT — a NEW report that `supersedes` the previous (never overwrite, like
 * Observation/Consent). Co-signature (senior review) is optional and does not alter signed content.
 *
 * ⚠️ `narrative` is the clinician's CLINICAL VOICE: the application freezes and signs entered content
 * faithfully; it produces NO new clinical assertion (not a §7 stop point).
 */
export interface ClinicalReport extends SyncMeta {
  kind: 'ClinicalReport'
  patientId: string
  /** Documented encounter (optional — report outside encounter allowed). */
  encounterId?: string
  /** Report author (= `createdBy` in practice; explicit stable business field). */
  authorId: string
  /** Author display name, FROZEN at draft creation (snapshot). */
  authorName: string
  title: string
  /** Conclusion / free-text clinical narrative, entered by clinician. */
  narrative: string
  /** Absent: `consultation`. Fixed when the draft is created. */
  purpose?: ClinicalReportPurpose
  /**
   * A letter's addressee (facility, service or practitioner), as the author wrote it. Editable while
   * draft; frozen into `contentSnapshot` at signature, which is what a printed letter shows.
   */
  recipient?: string
  status: ClinicalReportStatus
  /**
   * FROZEN snapshot (canonical JSON) of structured content (identity + encounter + observations) at
   * signature — signed document stays faithful even if observations are corrected later. Absent while
   * report is draft.
   */
  contentSnapshot?: string
  /** Author signature — present from `status = 'final'`. */
  signature?: ReportSignature
  /** Optional co-signature (second reader / senior) — after finalization. */
  coSignature?: ReportSignature
  /**
   * CLEAR co-signatory id (= `coSignature.signatoryId`), written by the co-sign act. It is the
   * server-observable marker the privileged-field rule (`report:cosign`) gates on: the sealed
   * `coSignature` alone is invisible to the server, so a `report:write` holder could otherwise seal a
   * forged senior co-signature into `enc` with no server control. Readers render the co-signature
   * ONLY when this matches `coSignature.signatoryId` (see `reportSignatureLines`), mirroring the
   * clear `validatedBy` / `reportSignature` markers on lab / imaging.
   */
  coSignedBy?: string
  /** Finalization timestamp (= `signature.signedAt`). */
  finalizedAt?: string
  /** Amendment: finalized report this one corrects and replaces (append-only). */
  supersedes?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Medical certificates — templated issued documents.
// ─────────────────────────────────────────────────────────────────────────────

/** Certificate template identifiers (English in code; French labels in i18n). */
export type CertificateTemplateId = 'sick-leave' | 'attendance' | 'fitness'

/** Lifecycle: editable draft → issued (signed + numbered, IMMUTABLE). */
export type CertificateStatus = 'draft' | 'issued'

/** Fitness conclusion — clinician choice, never auto-asserted by the app. */
export type FitnessConclusion = 'fit' | 'unfit' | 'fit-with-restrictions'

export interface SickLeaveFields {
  templateId: 'sick-leave'
  startDate: string // YYYY-MM-DD
  endDate: string // YYYY-MM-DD
  partial?: boolean
  reasonNote?: string
}

export interface AttendanceFields {
  templateId: 'attendance'
  presenceDate: string // YYYY-MM-DD
  timeFrom?: string // HH:MM
  timeTo?: string // HH:MM
}

export interface FitnessFields {
  templateId: 'fitness'
  examinedOn: string // YYYY-MM-DD
  conclusion: FitnessConclusion
  restrictionsNote?: string
  validUntil?: string // YYYY-MM-DD
}

export type CertificateFields = SickLeaveFields | AttendanceFields | FitnessFields

/**
 * Templated MEDICAL CERTIFICATE. Draft → issued with registry number and integrity
 * seal. Correction creates a NEW certificate (no amend/cosign in v1).
 *
 * ⚠️ Field values are the clinician's choices/text. The application freezes and signs them; it
 * produces no clinical assertion of its own. Fitness/sick-leave wording needs §7 clinical (and
 * often legal) validation before production use.
 */
export interface MedicalCertificate extends SyncMeta {
  kind: 'MedicalCertificate'
  patientId: string
  encounterId?: string
  templateId: CertificateTemplateId
  /** Registry number allocated at issue, e.g. C-26-0001. Absent while draft. */
  readableId?: string
  authorId: string
  /** Author display name, FROZEN at draft creation (snapshot). */
  authorName: string
  status: CertificateStatus
  fields: CertificateFields
  /** Optional free clinician note (never auto-generated). */
  notes?: string
  /** Author signature — present from `status = 'issued'`. Same shape as ReportSignature. */
  signature?: ReportSignature
  /** Issue timestamp (= `signature.signedAt`). */
  issuedAt?: string
}
