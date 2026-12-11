import type { Delivery } from '@kenelafia/domain/entities'
import type { OmopProcedureInput } from '@kenelafia/omop-cdm/build'

/**
 * No warehouse procedure vocabulary: `DELIVERY|<mode>` or bare `DELIVERY` (distinct from `ACT-…`).
 */
const DELIVERY_SOURCE_PREFIX = 'DELIVERY'

/**
 * Completed maternal deliveries → OMOP `procedure_occurrence` (same scope as FHIR maternal Procedure).
 * Only `completed` with `deliveredAt`; free-text and `births[]` stay out (§5 / §7).
 */
export function projectDeliveryFacts(deliveries: readonly Delivery[]): OmopProcedureInput[] {
  const out: OmopProcedureInput[] = []
  for (const d of deliveries) {
    if (d.status !== 'completed' || !d.deliveredAt) continue
    out.push({
      startDate: d.deliveredAt.slice(0, 10),
      localCode: d.deliveryMode ? `${DELIVERY_SOURCE_PREFIX}|${d.deliveryMode}` : DELIVERY_SOURCE_PREFIX,
      category: 'obstetric',
      encounterId: d.encounterId,
    })
  }
  return out
}

/** Completed-delivery dates — must widen the patient's observation period. */
export function deliveryEventDates(deliveries: readonly Delivery[]): string[] {
  return deliveries
    .filter((d) => d.status === 'completed' && d.deliveredAt)
    .map((d) => d.deliveredAt!.slice(0, 10))
}
