import type { SyncMeta } from '../syncMeta'
import type { ReportSignature, ResultAcknowledgement } from './signature'

export type ImagingModality = 'radiography' | 'ultrasound' | 'ct-scan' | 'mri' | 'mammography' | 'other'

export type ImagingOrderStatus = 'requested' | 'acquired' | 'reported' | 'cancelled'

/**
 * Imaging exam request + its signed radiology report.
 *
 * Offline by design: the acquired images ride the EXISTING encrypted attachment chain
 * (`AttachmentCategory` `'imaging'` / `'clinical-photo'`), not this record — the photo taken on a
 * phone (wound, skin lesion, X-ray on a light box) is the real field use. Lifecycle:
 * `requested` → `acquired` (images attached) → `reported` (a clinician signs the interpretation).
 *
 * Sealed clinical fields, cleartext status/date for the worklist index, and an EMBEDDED nominative
 * report signature (the same `ReportSignature` integrity seal as `ClinicalReport`) rather than a
 * second entity. DICOM/PACS and teleradiology are deliberately out of scope.
 */
export interface ImagingOrder extends SyncMeta {
  kind: 'ImagingOrder'
  patientId: string
  orderedAt: string
  status: ImagingOrderStatus
  modality: ImagingModality
  /** Clinical indication / reason for the exam (sealed — free text, potential PHI). */
  indication: string
  /** Body region examined (sealed). */
  bodySite?: string
  practitionerId?: string
  encounterId?: string
  notes?: string
  /** Structured report findings (sealed). Present once `status === 'reported'`. */
  reportFindings?: string
  /** Report conclusion / impression (sealed). */
  reportConclusion?: string
  /**
   * Nominative integrity seal of the report — the same {@link ReportSignature} as a signed
   * `ClinicalReport` (who / when / SHA-256 of the report content). Present iff `status === 'reported'`.
   * A signed report is immutable; a correction re-signs over the new content.
   */
  reportSignature?: ReportSignature
  /**
   * The prescriber's (or a colleague's) reading of the signed report. Absent, or naming another
   * signed version, while the report waits in its prescriber's results to read.
   */
  reportAcknowledgement?: ResultAcknowledgement
}
