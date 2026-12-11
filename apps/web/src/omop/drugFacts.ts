import type { Prescription } from '@kenelafia/domain/entities'
import { supersededPrescriptionIds } from '@kenelafia/domain/prescription'
import type { OmopDrugInput } from '@kenelafia/omop-cdm/build'

/**
 * Namespace of a prescribed medicine: `drug_source_value` carries "DRUG|<local code>". The
 * warehouse recognizes a local code and resolves it via its mapping table, instead of receiving a
 * string it would confuse with a standard code.
 */
const DRUG_SOURCE_PREFIX = 'DRUG'

/**
 * Projects prescriptions into OMOP drug exposures (`drug_exposure`) — the most requested variable in
 * pharmaco-epidemiology, and the core of a real-world malaria or antibiotic-resistance study.
 *
 * SECURITY §5: DOSING (`dosage`, `frequency`, `instructions`) is FREE TEXT entered by the prescriber.
 * It never crosses the boundary, like any other narrative — a free field can carry a name, village, or
 * phone number. Only product identity (the local catalogue code), route (closed vocabulary),
 * quantity, and duration are exported.
 *
 * A CANCELLED prescription is excluded: it is not an exposure. Neither is one a revision REPLACED:
 * its row stays `active` by design, and exporting it beside its revision would count the same
 * treatment twice, with two overlapping exposure windows. The revision carries the exposure.
 * `prescriptions` must therefore hold the patient's whole list, revisions included.
 */
export function projectDrugFacts(prescriptions: Prescription[]): OmopDrugInput[] {
  const out: OmopDrugInput[] = []
  const superseded = supersededPrescriptionIds(prescriptions)
  for (const p of prescriptions) {
    if (p.status === 'cancelled' || superseded.has(p.id)) continue
    p.lines.forEach((line, index) => {
      // A free-typed line with no catalogue code has no stable identity at all, so it stays out
      // rather than entering the warehouse as unmatched noise.
      if (!line.code) return
      out.push({
        sourceId: `${p.id}#${index}`,
        startDate: p.prescribedAt.slice(0, 10),
        sourceCode: `${DRUG_SOURCE_PREFIX}|${line.code}`,
        durationDays: line.durationDays,
        quantity: line.quantity,
        route: line.route,
        encounterId: p.encounterId,
      })
    })
  }
  return out
}

/** Prescription exposure dates — must widen the patient's observation period. */
export function prescriptionEventDates(prescriptions: Prescription[]): string[] {
  return prescriptions
    .filter((p) => p.status !== 'cancelled' && p.lines.length > 0)
    .map((p) => p.prescribedAt.slice(0, 10))
}
