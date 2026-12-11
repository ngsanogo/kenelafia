/**
 * Data contract of the CLINICAL CONTENT PACK and its SIGNED manifest.
 *
 * Idea: clinical content (thresholds, doses, alerts, schedules, codes) is SAFETY DATA.
 * We compute a SHA-256 hash of it over a CANONICAL (deterministic) projection, and an author
 * authority signs OFFLINE a MANIFEST binding this hash + the clinical approval status +
 * the algorithm + the key identifier. The application VERIFIES this manifest at load time
 * (`contentTrust.ts`). The "clinician-approved" status lives INSIDE the signed payload → it is
 * UNFORGEABLE: without the private key, it is impossible to craft an "approved" manifest that
 * verifies.
 *
 * This module does NO verification crypto nor state — it only defines the SHAPES and the
 * canonical projection. Verification and the barrier are in `contentTrust.ts`.
 */
import { canonicalJson, sha256Hex } from '@/core/keyvault'
import type { SigningAlgorithm } from '@/core/signature'
import { contentPackSource } from './registry'

/** Manifest format — frozen in the signed payload. */
export const CONTENT_MANIFEST_FORMAT = 'kenelafia-content-manifest' as const

// ---------------------------------------------------------------------------
// Clinical APPROVAL status (§7 stop point). Defined HERE because it is a pack metadata,
// carried by the signed manifest; `contentTrust.ts` decides whether the embedded pack honours it.
// ---------------------------------------------------------------------------

/** Approval by a qualified clinician (identity + country, for §7 traceability). */
export interface ClinicianApproval {
  status: 'clinician-approved'
  approvedBy: string // name of the approving clinician
  country: string // country of practice (e.g. "ML") — protocols vary from one country to another
  approvedAt: string // ISO date of the approval
  contentVersion: string // approved content pack version
}

export type ClinicalContentStatus = { status: 'draft' } | ClinicianApproval

/** Safe default status: content is NOT approved until an "approved" signature is proven. */
export const DRAFT_STATUS: { status: 'draft' } = { status: 'draft' }

/** True if the status is a clinician approval (hence presentable as trustworthy). PURE. */
export function isApprovedStatus(status: ClinicalContentStatus): status is ClinicianApproval {
  return status.status === 'clinician-approved'
}

/**
 * Validates the SHAPE of an approval status read from a manifest (untrusted data). Returns the
 * typed status, or `null` if the shape is invalid (treated as not approved on the barrier side).
 */
export function parseApprovalStatus(value: unknown): ClinicalContentStatus | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.status === 'draft') return { status: 'draft' }
  if (v.status === 'clinician-approved') {
    const { approvedBy, country, approvedAt, contentVersion } = v
    if (
      typeof approvedBy === 'string' &&
      typeof country === 'string' &&
      typeof approvedAt === 'string' &&
      typeof contentVersion === 'string'
    ) {
      return { status: 'clinician-approved', approvedBy, country, approvedAt, contentVersion }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Canonical pack projection + hash
// ---------------------------------------------------------------------------

/** All signed clinical DATA (derived from the registry, SSOT — no duplicate field list). */
type ContentPackData = ReturnType<typeof contentPackSource>

/**
 * Canonical pack payload: the format + all clinical DATA from the registry. Serialized
 * canonically → hash. NB: does NOT cover the structure of executable predicates (code =
 * bundle integrity) — see the docstring of `registry.contentPackSource`.
 */
export type ContentPackPayload = { format: 'kenelafia-clinical-content' } & ContentPackData

/** Builds the canonical payload from the registry (SSOT). Deterministic. */
export function buildContentPackPayload(): ContentPackPayload {
  return { format: 'kenelafia-clinical-content', ...contentPackSource() }
}

/** SHA-256 hex hash of the payload (canonical JSON). Same content ⇒ same hash. */
export function contentPackHash(
  payload: ContentPackPayload = buildContentPackPayload(),
): Promise<string> {
  return sha256Hex(canonicalJson(payload))
}

// ---------------------------------------------------------------------------
// Signed manifest
// ---------------------------------------------------------------------------

/** Manifest: the document ACTUALLY signed. The signature covers `canonicalJson(manifest)`. */
export interface ContentPackManifest {
  format: typeof CONTENT_MANIFEST_FORMAT
  v: 1
  /** Algorithm BOUND in the signed payload (anti algorithm confusion/downgrade). */
  algorithm: SigningAlgorithm
  /** Fingerprint of the signing public key — selects the trust anchor (rejected if unknown). */
  keyId: string
  /** Content header version (display/traceability). */
  contentVersion: string
  /** Signed pack hash — MUST match the embedded content verified at load time. */
  contentHash: string
  /** Clinical approval status, UNFORGEABLE because inside the signed payload. */
  approval: ClinicalContentStatus
  /** ISO date of the signing ceremony. */
  signedAt: string
}

/** Signed pack published in the repository: manifest + detached base64 signature. */
export interface SignedContentPack {
  manifest: ContentPackManifest
  signature: string
}

/** The exact string we sign / verify (canonical JSON of the manifest). SSOT sign ⇄ verify. */
export function manifestSigningInput(manifest: ContentPackManifest): string {
  return canonicalJson(manifest)
}
