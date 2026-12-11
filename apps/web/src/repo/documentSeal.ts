import type { ReportSignature } from '@kenelafia/domain/entities'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import { canonicalJson, sha256Hex } from '@/core/keyvault'
import { nowIso } from '@/core/clock'

/**
 * The integrity seal, in one place.
 *
 * `reports/clinicalReport.ts`, `certificates/certificateSeal.ts` and `repo/imaging.ts` each need
 * the same triplet — who signed, when, and a SHA-256 fingerprint of the canonical content — but
 * keep their own `Signable*Content` projection, because what a document commits its signatory to
 * is document-specific and must stay explicit.
 *
 * This is not a PKI or qualified signature: there is no per-user key pair, so it proves
 * tamper-evidence and attribution, not non-repudiation to a third party. `packages/core/src/signature.ts`
 * holds the ECDSA P-256 primitive that would close that gap; don't describe this as "signing".
 */

/**
 * Frozen display name of the person writing under `ctx` — a snapshot, never a live link (a user can
 * be renamed). The session carries it; the account row is read only for a context built without it
 * (enrollment, benches), where the writer is the administrator who may read accounts.
 */
export async function actorName(repos: Repositories, ctx: WriteContext): Promise<string> {
  if (ctx.userName) return ctx.userName
  const user = await repos.users.get(ctx.userId)
  return user?.name ?? ctx.userId
}

/**
 * Builds the seal over `content`.
 *
 * `content` must be the document's signable projection — the exact fields the signatory commits to,
 * with no bookkeeping and no sync metadata. Including `updatedAt` or a version would make every
 * replication bump break the seal and turn a real tamper signal into noise.
 */
export async function sealContent(
  repos: Repositories,
  ctx: WriteContext,
  content: Record<string, unknown>,
  at?: string,
): Promise<ReportSignature> {
  return {
    signatoryId: ctx.userId,
    signatoryName: await actorName(repos, ctx),
    signatoryRole: ctx.role,
    signedAt: at ?? nowIso(),
    contentHash: await sha256Hex(canonicalJson(content)),
  }
}

/**
 * True if `content` still matches the fingerprint the seal bound.
 *
 * Returns false for an absent seal rather than throwing, and callers must treat "unsealed" and
 * "altered" as distinct: an unsealed document is not a tampered one, and conflating them would make
 * every legacy record look forged.
 */
export async function verifySeal(
  signature: ReportSignature | undefined,
  content: Record<string, unknown>,
): Promise<boolean> {
  if (!signature) return false
  return (await sha256Hex(canonicalJson(content))) === signature.contentHash
}
