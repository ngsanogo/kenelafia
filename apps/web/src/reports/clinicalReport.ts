import type { ClinicalReport, ReportSignature } from '@kenelafia/domain/entities'
import { canonicalJson, sha256Hex } from '@/core/keyvault'

/**
 * Clinical report seal: attribution + timestamp + integrity (`contentHash` = SHA-256 of canonical
 * signed content). Not PKI — an attributed integrity seal in the audited write log; tampering is
 * detectable via {@link verifyReportIntegrity}.
 */

/**
 * Bytes the signature seals (canonicalJson). Only what commits the signatory: identity, author,
 * title, narrative, frozen snapshot — not bookkeeping/sync fields.
 */
export interface SignableReportContent {
  patientId: string
  encounterId?: string
  authorId: string
  authorName: string
  title: string
  narrative: string
  /** Frozen structured snapshot (already a canonical JSON string). */
  contentSnapshot: string
}

/** Single projection of what the signature seals. */
export function signableContentOf(report: ClinicalReport): SignableReportContent {
  return {
    patientId: report.patientId,
    encounterId: report.encounterId,
    authorId: report.authorId,
    authorName: report.authorName,
    title: report.title,
    narrative: report.narrative,
    contentSnapshot: report.contentSnapshot ?? '',
  }
}

export async function reportContentHash(content: SignableReportContent): Promise<string> {
  return sha256Hex(canonicalJson(content))
}

/**
 * True when stored content still matches the author's sealed fingerprint. Co-signature seals the
 * same hash, so one check covers both.
 */
export async function verifyReportIntegrity(report: ClinicalReport): Promise<boolean> {
  const signature: ReportSignature | undefined = report.signature
  if (!signature) return false
  const hash = await reportContentHash(signableContentOf(report))
  return hash === signature.contentHash
}
