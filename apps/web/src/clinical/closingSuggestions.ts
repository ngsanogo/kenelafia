import type { DerivationProvenance, ObservationValue, Pregnancy } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Alert } from './alerts'
import { suggestRiskLevel } from './alerts'
import { resolveSchedule, resolveScheduleMode, suggestNextVisitDate } from './schedule'
import { DERIVATION_RULE, derivationProvenance } from './derivation'

/**
 * Values the SYSTEM fills in when a visit is CLOSED, with the recipe behind each one.
 *
 * Pure, so the decision of what an algorithm writes into a patient dossier is testable on its own,
 * independent of the UI that calls it.
 *
 * Only fills what the clinician left BLANK: a human answer is never overwritten.
 */
export interface ClosingSuggestions {
  values: Record<string, ObservationValue>
  /** Provenance per concept — every entry in `values` has one, by construction. */
  provenance: Map<string, DerivationProvenance>
}

export interface ClosingSuggestionInput {
  programId: string
  /** Answers as they stand; a present value is left untouched. */
  values: Record<string, unknown>
  alerts: Alert[]
  pregnancy?: Pick<Pregnancy, 'lmp'> | null
  site?: Pick<SiteSingleton, 'cpnSchedule'> | null
  /** Code of the ANC visit being closed (CPN1…), needed to find the next one in the calendar. */
  visitCode?: string
}

const EMPTY: ClosingSuggestions = { values: {}, provenance: new Map() }

export function closingSuggestions(input: ClosingSuggestionInput): ClosingSuggestions {
  if (input.programId !== 'cpn') return EMPTY

  const values: Record<string, ObservationValue> = {}
  const provenance = new Map<string, DerivationProvenance>()

  if (!input.values['niveau-risque']) {
    const risk = suggestRiskLevel(input.alerts)
    if (risk) {
      values['niveau-risque'] = risk
      provenance.set('niveau-risque', derivationProvenance(DERIVATION_RULE.cpnRiskLevel))
    }
  }

  const { pregnancy, site, visitCode } = input
  if (!input.values['date-prochaine-cpn'] && pregnancy?.lmp && site && visitCode) {
    const next = suggestNextVisitDate(pregnancy.lmp, visitCode, resolveSchedule(site))
    if (next) {
      values['date-prochaine-cpn'] = next
      // The ANC calendar is site configuration, OUTSIDE the signed pack and mutable: without it the
      // date cannot be re-derived later even with the right content pack.
      provenance.set(
        'date-prochaine-cpn',
        derivationProvenance(DERIVATION_RULE.cpnNextVisitDate, {
          schedule: resolveScheduleMode(site),
          visitCode,
        }),
      )
    }
  }

  return { values, provenance }
}
