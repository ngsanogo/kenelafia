import type { KenelafiaDB } from '@/repo/db/schema'
import type { Patient } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { pseudonymize } from '@/core/keyvault'
import {
  assertReidentifyPurpose,
  reidentifyAuditReason,
  type ReidentifyPurpose,
} from '@kenelafia/domain/researchWarehouse'
import { logAccess } from './accessLog'
import type { Repositories } from './repositories'
import { VaultLockedError, type ExportContext } from './researchExport'

/**
 * Controlled re-identification of a research pseudonym (spec §5.4).
 *
 * The pseudonym stays irreversible in any export; recovering the patient is only possible locally,
 * by an authorized person (`research:reidentify`), with a bounded purpose code plus free-text
 * justification, and every attempt is traced in the access log (`reidentify` action). No mapping
 * table is stored: the patient's pseudonym is recomputed with the session key and compared for
 * equality — impossible without an unlocked vault.
 */

/** Reuses export context (role + actor + session pseudonymization key). */
export type ReidentifyContext = ExportContext

export interface ReidentifyMatch {
  patientId: string
  readableId: string
  /** Human-readable label (name) — the authorized result of re-identification, never in the log. */
  displayName: string
  purpose: ReidentifyPurpose
}

export class ReasonRequiredError extends Error {
  readonly code = 'REASON_REQUIRED'
  constructor() {
    super('Re-identification denied: a justification is mandatory (traceability §5.4).')
    this.name = 'ReasonRequiredError'
  }
}

export async function reidentifyPseudonym(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: ReidentifyContext,
  pseudonym: string,
  purpose: string,
  reason: string,
): Promise<ReidentifyMatch | null> {
  assertPermissionForContext(ctx, 'research:reidentify') // hard deny if unauthorized
  if (!ctx.pseudonymKey) throw new VaultLockedError()
  const purposeCode = assertReidentifyPurpose(purpose)
  const justification = reason.trim()
  if (!justification) throw new ReasonRequiredError() // no silent re-identification

  // Scan raw rows: pseudonym is recomputed from `id` alone, which stays cleartext.
  // No decryption here — otherwise we would open every record to designate one.
  const target = pseudonym.trim()
  const rows = await db.patients.where('del').equals(0).toArray()
  let raw: Patient | undefined
  for (const p of rows) {
    if ((await pseudonymize(ctx.pseudonymKey, p.id)) === target) {
      raw = p
      break
    }
  }

  // Systematic audit — success or failure — with purpose + justification. Non-blocking for the flow.
  // `readableId` stays cleartext at rest: the log designates the target without decrypting.
  await logAccess(
    db,
    {
      actor: ctx.actor,
      action: 'reidentify',
      targetType: 'Patient',
      targetId: raw?.id,
      targetLabel: raw ? raw.readableId : `unknown pseudonym (${target})`,
      reason: reidentifyAuditReason(purposeCode, justification),
    },
    repos.keyProvider,
  )

  if (!raw) return null

  // `family` / `given` live only in the `enc` envelope (cf. sealOptions: only `readableId` and
  // `mergedInto` stay cleartext): the raw row above names no one. Hydrating the single match is
  // what yields `displayName` — the authorized result of the operation (§5.4).
  const match = await repos.patients.get(raw.id)
  // Absent ⇒ record was deleted between scan and hydration: "no match" is then the exact answer,
  // and the attempt is already traced above.
  if (!match) return null
  return {
    patientId: match.id,
    readableId: match.readableId,
    displayName: [match.family, ...(match.given ?? [])].filter(Boolean).join(' '),
    purpose: purposeCode,
  }
}
