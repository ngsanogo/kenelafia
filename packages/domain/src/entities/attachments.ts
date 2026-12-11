import type { SyncMeta } from '../syncMeta'

/** Attachment binary sync status (v2). */
export type AttachmentUploadStatus =
  'local-only' | 'pending-upload' | 'uploading' | 'synced' | 'pending-download' | 'error'

/** Attached document kind (display grouping; FHIR DocumentReference.category eventually). */
export type AttachmentCategory =
  | 'lab-result' // external lab result
  | 'imaging' // imaging / radiology report
  | 'referral' // referral letter
  | 'clinical-photo' // clinical photo (wound, lesion…)
  | 'id-document' // ID / insurance card
  | 'consent-form' // signed consent form
  | 'other'

/**
 * Attachment metadata only — bytes live in `attachmentBlobs` (outside SyncMeta) so sync stays light.
 * Aligned with FHIR `DocumentReference`. `sha256` seals integrity and dedupes. Identifying content
 * is subject to at-rest encryption with other clinical stores (arc); not sealed in v1, like Observation.
 */
export interface Attachment extends SyncMeta {
  kind: 'Attachment'
  patientId: string
  /** Attached encounter (optional — document outside encounter allowed). */
  encounterId?: string
  /** Document label (entered or derived from filename). */
  title: string
  category: AttachmentCategory
  /** MIME type (image/jpeg, image/png, image/webp, application/pdf). */
  contentType: string
  /** File size in bytes. */
  size: number
  /** SHA-256 (hex) of bytes — integrity + anti-duplicate. */
  sha256: string
  /** Original filename (informational). */
  fileName?: string
  note?: string
  /** S3 object key (`{siteId}/attachments/{id}`) — set after successful upload. */
  objectKey?: string
  /** Binary sync progress + server metadata. */
  uploadStatus?: AttachmentUploadStatus
}

/**
 * Attachment bytes — separate store, outside SyncMeta/journal. Key = `Attachment` id. At rest:
 * `enc` (AES-GCM under session DEK) or legacy plaintext `bytes` during migration.
 */
export interface AttachmentBlob {
  /** = Attachment id. */
  id: string
  /** Legacy plaintext bytes (migrated to `enc` on first unlock). */
  bytes?: ArrayBuffer
  /** Sealed payload `{ bytes, contentType }`. */
  enc?: import('@kenelafia/core/keyvault').SealedBlob
  contentType: string
}
