import type {
  Attachment,
  AttachmentCategory,
  ClinicalReport,
  ReportSignature,
} from '@kenelafia/domain/entities'
import { toB64 } from '@/core/keyvault'
import { EXTENSION, EXTERNAL_SYSTEM, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { loincDisplayName } from '@kenelafia/domain/reference/loincNames'
import type { FhirCoding, FhirExtension, FhirResource } from './types'
import { meta, ref, syncExtensions } from './common'

// ── Clinical documents → FHIR DocumentReference (signed reports + attachments) ────────────

/** Converts a hex digest to bytes (for base64 `Attachment.hash`). */
function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

/** LOINC type for a consultation report (standard document code, not a clinical assertion). */
const CONSULTATION_NOTE_CODE = '11488-4'
const CONSULTATION_NOTE_LOINC: FhirCoding = {
  system: EXTERNAL_SYSTEM.loinc,
  code: CONSULTATION_NOTE_CODE,
  display: loincDisplayName(CONSULTATION_NOTE_CODE),
}

/** Labels (English, code language) for document categories — CodeableConcept display. */
const ATTACHMENT_CATEGORY_DISPLAY: Record<AttachmentCategory, string> = {
  'lab-result': 'Laboratory result',
  imaging: 'Imaging report',
  referral: 'Referral letter',
  'clinical-photo': 'Clinical photograph',
  'id-document': 'Identification document',
  'consent-form': 'Consent form',
  other: 'Other document',
}

/** FHIR `docStatus` by state (draft → preliminary, signed → final, signed amendment → amended). */
function reportDocStatus(r: ClinicalReport): 'preliminary' | 'final' | 'amended' {
  if (r.status !== 'final') return 'preliminary'
  return r.supersedes ? 'amended' : 'final'
}

/** Signature seal (author or co-signer) → composite extension `reportSignature`. */
function reportSignatureExtension(
  sig: ReportSignature,
  signatureType: 'author' | 'cosigner',
): FhirExtension {
  return {
    url: EXTENSION.reportSignature,
    extension: [
      { url: 'signatureType', valueCode: signatureType },
      { url: 'signatoryName', valueString: sig.signatoryName },
      { url: 'signatoryRole', valueCode: sig.signatoryRole },
      { url: 'signedAt', valueDateTime: sig.signedAt },
      { url: 'contentHash', valueString: sig.contentHash },
    ],
  }
}

/**
 * Signed report → FHIR DocumentReference R4 (interop boundary: referral letter, transfer).
 * Narrative is EMBEDDED (base64 text/plain, self-contained document). Signature is carried both by
 * standard `authenticator` (human-readable) and `reportSignature` extension (seal: role, timestamp,
 * SHA-256 fingerprint of canonical signed content). Emits `context.encounter` and `relatesTo=replaces`
 * (amendment) from entity fields; the BUNDLE prunes dangling ones (missing encounter/report in
 * snapshot), like `derivedFrom` on a corrected Observation.
 */
export function clinicalReportToFhir(r: ClinicalReport): FhirResource {
  const extension: FhirExtension[] = [...syncExtensions(r)]
  if (r.signature) extension.push(reportSignatureExtension(r.signature, 'author'))
  if (r.coSignature) extension.push(reportSignatureExtension(r.coSignature, 'cosigner'))
  const created = r.finalizedAt ?? r.createdAt
  const res: FhirResource = {
    resourceType: 'DocumentReference',
    id: r.id,
    meta: meta(r),
    extension,
    status: 'current',
    docStatus: reportDocStatus(r),
    type: { coding: [CONSULTATION_NOTE_LOINC], text: r.title },
    subject: ref('Patient', r.patientId),
    date: created,
    author: [{ display: r.authorName }],
    description: r.title,
    content: [
      {
        attachment: {
          contentType: 'text/plain; charset=utf-8',
          language: 'fr',
          data: toB64(new TextEncoder().encode(r.narrative)),
          title: r.title,
          creation: created,
        },
      },
    ],
  }
  if (r.signature) res.authenticator = { display: r.signature.signatoryName }
  if (r.encounterId) res.context = { encounter: [ref('Encounter', r.encounterId)] }
  if (r.supersedes) {
    res.relatesTo = [{ code: 'replaces', target: ref('DocumentReference', r.supersedes) }]
  }
  return res
}

/**
 * Attachment → FHIR DocumentReference R4. METADATA DocumentReference: in v1 bytes are LOCAL to the
 * workstation, so neither `data` nor `url` — only MIME type, size, title, and fingerprint
 * (`Attachment.hash` = base64 SHA-256) are exported. `context.encounter` pruned by bundle if dangling.
 */
export function attachmentToFhir(a: Attachment): FhirResource {
  const catCoding: FhirCoding = {
    system: `${CODE_SYSTEM.valueSet}/attachment-category`,
    code: a.category,
    display: ATTACHMENT_CATEGORY_DISPLAY[a.category],
  }
  const res: FhirResource = {
    resourceType: 'DocumentReference',
    id: a.id,
    meta: meta(a),
    extension: syncExtensions(a),
    status: 'current',
    category: [{ coding: [catCoding] }],
    subject: ref('Patient', a.patientId),
    date: a.createdAt,
    description: a.title,
    content: [
      {
        attachment: {
          contentType: a.contentType,
          size: a.size,
          title: a.title,
          hash: toB64(hexToBytes(a.sha256)),
          creation: a.createdAt,
        },
      },
    ],
  }
  if (a.encounterId) res.context = { encounter: [ref('Encounter', a.encounterId)] }
  return res
}
