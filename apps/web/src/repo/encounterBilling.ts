import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Invoice } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import {
  consultTariffCodeForProgram,
  invoiceLineFromTariff,
  invoiceLinesForVisit,
} from '@kenelafia/domain/encounterBilling'
import { createInvoice, listTariffs } from './billing'
import { resolveMerged } from './patients'

/**
 * Bill a finished consultation visit: one invoice line from the program's consultation tariff.
 * Idempotent guard: refuses if an issued invoice already references this encounter.
 */

export class EncounterAlreadyBilledError extends Error {
  readonly code = 'ENCOUNTER_ALREADY_BILLED'
  constructor() {
    super('This encounter already has an issued consultation invoice.')
    this.name = 'EncounterAlreadyBilledError'
  }
}

export class ConsultTariffMissingError extends Error {
  readonly code = 'CONSULT_TARIFF_MISSING'
  constructor(code: string) {
    super(`Consultation tariff "${code}" is missing from the active tariff grid.`)
    this.name = 'ConsultTariffMissingError'
  }
}

export interface BillEncounterConsultationInput {
  patientId: string
  encounterId: string
  programId: ProgramId
  notes?: string
}

/** True when at least one non-void issued invoice references the encounter. */
export async function hasEncounterConsultationInvoice(
  db: KenelafiaDB,
  encounterId: string,
): Promise<boolean> {
  // `encounterId` is a declared index and a clearKey, so this query stays targeted instead of
  // scanning every active invoice at the site.
  const rows = await db.invoices.where('encounterId').equals(encounterId).toArray()
  return rows.some((i) => i.del === 0 && i.status === 'issued')
}

/** Returns the first issued invoice linked to the encounter, if any. */
export async function findEncounterConsultationInvoice(
  db: KenelafiaDB,
  encounterId: string,
): Promise<Invoice | undefined> {
  const rows = await db.invoices.where('encounterId').equals(encounterId).toArray()
  return rows.find((i) => i.del === 0 && i.status === 'issued')
}

/** Issue a consultation invoice for one encounter. RBAC `billing:manage`. */
export async function billEncounterConsultation(
  db: KenelafiaDB,
  repos: Repositories,
  input: BillEncounterConsultationInput,
  ctx: WriteContext,
): Promise<Invoice> {
  assertPermissionForContext(ctx, 'billing:manage')

  if (await hasEncounterConsultationInvoice(db, input.encounterId)) {
    throw new EncounterAlreadyBilledError()
  }

  const tariffCode = consultTariffCodeForProgram(input.programId)
  const tariffs = await listTariffs(db, repos)
  const tariff = tariffs.find((t) => t.code === tariffCode)
  if (!tariff) throw new ConsultTariffMissingError(tariffCode)

  const patient = await resolveMerged(repos, input.patientId)
  const encounter = await repos.encounters.get(input.encounterId)
  // A sensitive visit must never put the act's name on the invoice the till prints.
  const lines = invoiceLinesForVisit([invoiceLineFromTariff(tariff)], encounter?.sensitive)

  return createInvoice(
    db,
    repos,
    {
      patientId: input.patientId,
      encounterId: input.encounterId,
      lines,
      coverage: patient?.coverage,
      notes: input.notes?.trim() ?? undefined,
    },
    ctx,
  )
}
