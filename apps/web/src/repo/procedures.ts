import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Procedure, ProcedureCategory, ProcedureLaterality } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import { findProcedure } from '@/clinical/procedureCatalog'
import { mergedAliasIds } from './patients'

/**
 * Performed clinical acts (`Procedure`).
 *
 * Mirrors `repo/imaging.ts`: writes are RBAC-guarded then delegated to the sealed repository; list
 * functions read the cleartext index (patientId / status / performedAt) and rehydrate, because the
 * act code, its label and every clinical detail live inside the encrypted envelope.
 *
 * Not auto-billed: `tariffCodeFor` only suggests the tariff attached to the act in the catalogue;
 * issuing the invoice stays an explicit cashier gesture, and a free or written-off act must remain
 * recordable.
 */

export class UnknownProcedureCodeError extends Error {
  readonly code = 'UNKNOWN_PROCEDURE_CODE'
  constructor(readonly procedureCode: string) {
    super(`Unknown procedure code: ${procedureCode}`)
    this.name = 'UnknownProcedureCodeError'
  }
}

export interface RecordProcedureInput {
  patientId: string
  /** Catalogue code — resolved here so `label`/`category` are frozen onto the record. */
  code: string
  encounterId?: string
  performerId?: string
  bodySite?: string
  laterality?: ProcedureLaterality
  indicationCode?: string
  outcome?: string
  notes?: string
  /** Defaults to now. Pass an explicit instant when back-entering an act performed earlier. */
  performedAt?: string
}

/**
 * Freezes catalogue label + category onto the record.
 *
 * Refuses an unknown code rather than storing it with an empty label: a `Procedure` whose label the
 * chart cannot render is an act nobody can read back, and a silently-accepted typo would be
 * invisible until someone opened the record months later.
 */
function frozenFromCatalog(code: string): { label: string; category: ProcedureCategory } {
  const entry = findProcedure(code)
  if (!entry) throw new UnknownProcedureCodeError(code)
  return { label: entry.label, category: entry.category }
}

/** Records an act that has been performed (`completed`). Needs `clinical:write`. */
export async function recordProcedure(
  _db: KenelafiaDB,
  repos: Repositories,
  input: RecordProcedureInput,
  ctx: WriteContext,
): Promise<Procedure> {
  assertPermissionForContext(ctx, 'clinical:write')
  const { label, category } = frozenFromCatalog(input.code)
  return repos.procedures.create(
    {
      patientId: input.patientId,
      status: 'completed',
      performedAt: input.performedAt ?? nowIso(),
      code: input.code,
      label,
      category,
      encounterId: input.encounterId,
      performerId: input.performerId ?? ctx.userId,
      bodySite: input.bodySite,
      laterality: input.laterality,
      indicationCode: input.indicationCode,
      outcome: input.outcome,
      notes: input.notes,
    },
    ctx,
  )
}

async function hydrateAll(repos: Repositories, rows: readonly Procedure[]): Promise<Procedure[]> {
  return repos.procedures.hydrateRows(rows)
}

const NEWEST_FIRST = (a: Procedure, b: Procedure) =>
  a.performedAt < b.performedAt ? 1 : a.performedAt > b.performedAt ? -1 : 0

/** Act history for a patient (merged aliases included), most recent first. */
export async function listPatientProcedures(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Procedure[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.procedures.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort(NEWEST_FIRST)
}

/**
 * Tariff suggested for an act, or `undefined` when the catalogue attaches none.
 *
 * Reads the current catalogue by code rather than a value frozen on the record: prices and their
 * mapping are a site setting that legitimately changes, whereas the clinical label must not.
 */
export function tariffCodeFor(procedure: Pick<Procedure, 'code'>): string | undefined {
  return findProcedure(procedure.code)?.tariffCode
}
