import type { Immunization } from '@kenelafia/domain/entities'
import type { OmopDrugInput } from '@kenelafia/omop-cdm/build'

/** Namespace of an administered vaccine: `VACCINE|<local code>` (distinct from prescribed `DRUG|`). */
const VACCINE_SOURCE_PREFIX = 'VACCINE'

/**
 * Administered doses → OMOP `drug_exposure`. Only `completed`; free-text stays out (§5).
 * Lot number IS exported (recall key, not narrative). The vaccine leaves under its namespaced
 * local code; the warehouse maps it — never an invented Athena `concept_id`.
 */
export function projectImmunizationFacts(immunizations: readonly Immunization[]): OmopDrugInput[] {
  const out: OmopDrugInput[] = []
  for (const dose of immunizations) {
    if (dose.status !== 'completed') continue
    if (!dose.vaccineCode) continue
    out.push({
      sourceId: dose.id,
      startDate: dose.administeredAt.slice(0, 10),
      sourceCode: `${VACCINE_SOURCE_PREFIX}|${dose.vaccineCode}`,
      // One administered dose = one-day exposure; no prescribed duration.
      quantity: dose.doseNumber ?? 1,
      route: dose.route,
      encounterId: dose.encounterId,
      lotNumber: dose.lotNumber,
    })
  }
  return out
}

/** Completed-dose dates — must widen the patient's observation period. */
export function immunizationEventDates(immunizations: readonly Immunization[]): string[] {
  return immunizations
    .filter((d) => d.status === 'completed' && d.vaccineCode)
    .map((d) => d.administeredAt.slice(0, 10))
}
