/**
 * Clinical content trust barrier — the §7 stop point made UNFALSIFIABLE.
 *
 * On load, verifies the pack's own STRUCTURE (`validateContentPack`) and then the signed manifest
 * of the content pack (`content-pack.signed.json`):
 *   1. the manifest is well formed and binds the expected algorithm;
 *   2. its key (`keyId`) is an embedded TRUST ANCHOR (`trust-anchors.json`) — otherwise reject;
 *   3. the signature is valid under that key;
 *   4. the signed fingerprint matches the ACTUALLY embedded content (otherwise: content altered since
 *      signing).
 * Clinical approval status is honored ONLY if all 4 pass. Otherwise we ALWAYS fall back to the safe
 * `draft` status (nothing is presented as reliable). An integrity break (tampering, untrusted key)
 * sets `integrityFailure` → the UI shows a STRONGER warning.
 *
 * `verifyContentPackTrust` is PURE (all inputs explicit) → testable without state. The boot cache
 * (`initContentTrust`/`getContentTrust`) memoizes the result of a single verification at startup,
 * defaulting to the safe `draft` status.
 */
import { importPublicKey, keyFingerprint, verifyText, SIGNING_ALGORITHM } from '@/core/signature'
import {
  buildContentPackPayload,
  contentPackHash,
  manifestSigningInput,
  parseApprovalStatus,
  isApprovedStatus,
  CONTENT_MANIFEST_FORMAT,
  DRAFT_STATUS,
  type ClinicalContentStatus,
  type ContentPackManifest,
  type SignedContentPack,
} from './contentPack'
import { validateContentPack } from './registry'
import signedPackJson from './content-pack.signed.json'
import trustAnchorsJson from './trust-anchors.json'

/**
 * Why an embedded public key is allowed to sign clinical content.
 *
 * - `development` — CI, demo, E2E. Production images refuse a pack verified under this purpose
 *   unless the build is a known draft bench (`allowsDraftClinicalContentBoot`).
 * - `production` — key from the documented ceremony (`docs/runbooks/clinical-content-ceremony.md`).
 */
export type TrustAnchorPurpose = 'development' | 'production'

/** One trust anchor: a PUBLIC key authorized to sign clinical content. */
export interface TrustAnchor {
  label: string
  purpose: TrustAnchorPurpose
  keyId: string
  jwk: JsonWebKey
}

type ContentTrustState =
  | 'verified-approved' // signature OK, trusted key, matching content, "approved" status
  | 'verified-draft' // signature OK, trusted key, matching content, "draft" status
  | 'unsigned' // no embedded signed pack
  | 'untrusted-key' // signing key outside trust anchors
  | 'bad-signature' // invalid signature
  | 'hash-mismatch' // signature OK but content differs from what was signed
  | 'malformed' // malformed manifest / unexpected algorithm
  | 'invalid-content' // pack internally inconsistent (`validateContentPack`), whatever its signature

export interface ContentTrustResult {
  state: ContentTrustState
  /** Retained status: `draft` except for `verified-approved`. Drives the clinical barrier. */
  status: ClinicalContentStatus
  /** True when INTEGRITY is compromised (tampering / untrusted key) → stronger warning. */
  integrityFailure: boolean
  keyId?: string
  /** Purpose of the matching embedded anchor — drives the DEV-anchor boot refusal. */
  anchorPurpose?: TrustAnchorPurpose
  /** Label of the matching embedded anchor (e.g. `dev-2026`). */
  anchorLabel?: string
  contentVersion?: string
  /** Inconsistencies reported by {@link validateContentPack}. Present only for `invalid-content`. */
  contentProblems?: string[]
}

function draft(state: ContentTrustState, integrityFailure: boolean): ContentTrustResult {
  return { state, status: DRAFT_STATUS, integrityFailure }
}

function isTrustAnchorPurpose(value: unknown): value is TrustAnchorPurpose {
  return value === 'development' || value === 'production'
}

/** Parse embedded anchors; entries missing a valid `purpose` are dropped (fail-closed). */
export function parseTrustAnchors(raw: { anchors?: unknown } | null | undefined): TrustAnchor[] {
  const list = raw?.anchors
  if (!Array.isArray(list)) return []
  const out: TrustAnchor[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const a = entry as Record<string, unknown>
    if (typeof a.label !== 'string' || typeof a.keyId !== 'string') continue
    if (!isTrustAnchorPurpose(a.purpose)) continue
    if (!a.jwk || typeof a.jwk !== 'object') continue
    out.push({
      label: a.label,
      purpose: a.purpose,
      keyId: a.keyId,
      jwk: a.jwk,
    })
  }
  return out
}

function isWellFormedManifest(m: unknown): m is ContentPackManifest {
  if (!m || typeof m !== 'object') return false
  const x = m as Record<string, unknown>
  return (
    x.format === CONTENT_MANIFEST_FORMAT &&
    x.v === 1 &&
    typeof x.algorithm === 'string' &&
    typeof x.keyId === 'string' &&
    typeof x.contentVersion === 'string' &&
    typeof x.contentHash === 'string' &&
    typeof x.signedAt === 'string' &&
    typeof x.approval === 'object' &&
    x.approval !== null
  )
}

/**
 * Verifies a signed pack against live content and a set of anchors. PURE and stateless.
 * Never throws: any anomaly falls back to safe `draft` (with `integrityFailure` when applicable).
 */
export async function verifyContentPackTrust(
  signed: SignedContentPack | null | undefined,
  liveContentHash: string,
  anchors: TrustAnchor[],
): Promise<ContentTrustResult> {
  if (!signed || typeof signed !== 'object' || !('manifest' in signed) || !('signature' in signed)) {
    return draft('unsigned', false)
  }
  const { manifest, signature } = signed
  if (!isWellFormedManifest(manifest) || typeof signature !== 'string') {
    return draft('malformed', true)
  }
  // BOUND algorithm: reject anything other than the expected algorithm (anti-downgrade).
  if (manifest.algorithm !== SIGNING_ALGORITHM) return draft('malformed', true)

  const approval = parseApprovalStatus(manifest.approval)
  if (!approval) return draft('malformed', true)

  // Select the anchor by RECOMPUTED key fingerprint (we do not trust the stored `keyId` field). The
  // verifying key must be an embedded anchor whose fingerprint == manifest.keyId.
  let matched: TrustAnchor | undefined
  for (const anchor of anchors) {
    if ((await keyFingerprint(anchor.jwk)) === manifest.keyId) {
      matched = anchor
      break
    }
  }
  if (!matched) return { ...draft('untrusted-key', true), keyId: manifest.keyId }

  // importPublicKey REJECTS structurally invalid EC JWKs (malformed coordinates). This function must
  // never throw (defense in depth for every caller, not just boot).
  let publicKey: CryptoKey
  try {
    publicKey = await importPublicKey(matched.jwk)
  } catch {
    return { ...draft('untrusted-key', true), keyId: manifest.keyId }
  }
  const signatureOk = await verifyText(publicKey, signature, manifestSigningInput(manifest))
  if (!signatureOk) return { ...draft('bad-signature', true), keyId: manifest.keyId }

  if (manifest.contentHash !== liveContentHash) {
    return {
      state: 'hash-mismatch',
      status: DRAFT_STATUS,
      integrityFailure: true,
      keyId: manifest.keyId,
      anchorPurpose: matched.purpose,
      anchorLabel: matched.label,
      contentVersion: manifest.contentVersion,
    }
  }

  const provenance = {
    keyId: manifest.keyId,
    anchorPurpose: matched.purpose,
    anchorLabel: matched.label,
    contentVersion: manifest.contentVersion,
  } as const

  // Everything proven: honor the approval status carried by the SIGNED payload.
  if (isApprovedStatus(approval)) {
    return {
      state: 'verified-approved',
      status: approval,
      integrityFailure: false,
      ...provenance,
    }
  }
  return {
    state: 'verified-draft',
    status: DRAFT_STATUS,
    integrityFailure: false,
    ...provenance,
  }
}

// ---------------------------------------------------------------------------
// EMBEDDED artifacts (app bundle) — the trust root and the published signed pack.
// ---------------------------------------------------------------------------

/** Embedded trust anchors. Development purpose must not boot outside draft benches. */
export const TRUST_ANCHORS: TrustAnchor[] = parseTrustAnchors(trustAnchorsJson)

/** Signed pack published in the repository (or null if absent). */
export const EMBEDDED_SIGNED_PACK: SignedContentPack | null =
  (signedPackJson as unknown as SignedContentPack) ?? null

// ---------------------------------------------------------------------------
// Boot cache: default = safe `draft` status until verification has run.
// ---------------------------------------------------------------------------

let cached: ContentTrustResult = draft('unsigned', false)

/** Current trust result (synchronous read for the UI). Safe default before `initContentTrust`. */
export function getContentTrust(): ContentTrustResult {
  return cached
}

/**
 * True if the clinical content is approved by a clinician AND proven by signature, hence
 * presentable as trustworthy (§7: until then, nothing derived from it — alerts, thresholds — may
 * be). Without an argument: reads the trust state verified at boot (safe default `draft`).
 */
export function isClinicalContentApproved(
  status: ClinicalContentStatus = getContentTrust().status,
): boolean {
  return isApprovedStatus(status)
}

/**
 * Verifies the EMBEDDED pack against live content once at startup and memoizes the result.
 * Never throws (any unexpected error → safe `malformed`).
 *
 * STRUCTURE is checked before PROVENANCE, and that order is the point. A signature proves who
 * published the pack; it proves nothing about whether the pack can be used correctly. A concept
 * pointing at a value set that does not exist, a coded concept with no answer set or a malformed
 * ICD-10 code produce wrong care decisions and a wrong export no matter how impeccably they were
 * signed — so a pack that fails `validateContentPack()` is never honoured as approved, even when
 * every cryptographic check would pass. Wiring this check at boot, not only in tests, is what makes
 * it a barrier rather than an assertion about the repository.
 */
export async function initContentTrust(): Promise<ContentTrustResult> {
  try {
    const contentProblems = validateContentPack()
    if (contentProblems.length > 0) {
      cached = { ...draft('invalid-content', true), contentProblems }
      return cached
    }
    const liveHash = await contentPackHash(buildContentPackPayload())
    cached = await verifyContentPackTrust(EMBEDDED_SIGNED_PACK, liveHash, TRUST_ANCHORS)
  } catch {
    cached = draft('malformed', true)
  }
  return cached
}

/** Forces the cache (UI tests simulating a given trust state). */
export function __setContentTrustForTests(result: ContentTrustResult): void {
  cached = result
}

/** Resets the cache to the safe default (isolation between tests). */
export function __resetContentTrustForTests(): void {
  cached = draft('unsigned', false)
}
