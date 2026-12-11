import type { MedicalCertificate, ReportSignature } from '@kenelafia/domain/entities'
import { canonicalJson, sha256Hex } from '@/core/keyvault'

/** Certificate integrity seal: signatory, time, SHA-256 of canonical content — not PKI. */

export interface SignableCertificateContent {
  patientId: string
  encounterId?: string
  authorId: string
  authorName: string
  templateId: MedicalCertificate['templateId']
  fields: MedicalCertificate['fields']
  notes?: string
  readableId?: string
  // Signatory fields are sealed too (issuer may differ from drafter); `contentHash` is hash output, not input.
  signatoryId?: string
  signatoryName?: string
  signatoryRole?: string
  signedAt?: string
}

/** Projects a certificate onto its signable content (SSOT of what the signature seals). */
export function signableCertificateContentOf(cert: MedicalCertificate): SignableCertificateContent {
  return {
    patientId: cert.patientId,
    encounterId: cert.encounterId,
    authorId: cert.authorId,
    authorName: cert.authorName,
    templateId: cert.templateId,
    fields: cert.fields,
    notes: cert.notes,
    readableId: cert.readableId,
    signatoryId: cert.signature?.signatoryId,
    signatoryName: cert.signature?.signatoryName,
    signatoryRole: cert.signature?.signatoryRole,
    signedAt: cert.signature?.signedAt,
  }
}

/** SHA-256 (hex) of the canonical signable content. */
export async function certificateContentHash(content: SignableCertificateContent): Promise<string> {
  return sha256Hex(canonicalJson(content))
}

/**
 * True if the STORED content still matches the fingerprint sealed at issue.
 * False if unsigned or if a signed field has been altered.
 */
export async function verifyCertificateIntegrity(cert: MedicalCertificate): Promise<boolean> {
  const signature: ReportSignature | undefined = cert.signature
  if (!signature) return false
  const hash = await certificateContentHash(signableCertificateContentOf(cert))
  return hash === signature.contentHash
}
