import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import { observationSeries } from './clinical'
import { answerLabel, getConcept, historyConceptCodes, historyFamilyOf } from '@/clinical/registry'
import type { ConceptDef } from '@/clinical/types'

/**
 * Structured patient history: union of coded antecedents across all encounters, deduplicated by
 * (concept, answer code), most-recent first. A read-only projection over multi-select history
 * Observations, not a new entity.
 *
 * v1: "antecedents ever recorded", not a clinician-curated active problem list. Free-text fields
 * (`antecedents-medicaux`…) remain complementary.
 */
export interface PatientHistoryItem {
  conceptCode: string
  family: NonNullable<ConceptDef['historyFamily']>
  code: string
  label: string
  firstSeen: string
  lastSeen: string
  count: number
  lastEncounterId?: string
}

function codesFromValue(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  if (typeof value === 'string') return [value]
  return []
}

/** Builds the patient's structured history from every coded antecedent Observation. */
export async function listPatientHistory(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<PatientHistoryItem[]> {
  const byKey = new Map<string, PatientHistoryItem>()

  for (const conceptCode of historyConceptCodes()) {
    const family = historyFamilyOf(conceptCode)
    if (!family) continue
    const answerSet = getConcept(conceptCode)?.answerSet ?? ''
    const series = await observationSeries(db, repos, patientId, conceptCode)
    for (const o of series) {
      if (o.status === 'entered-in-error') continue
      for (const code of codesFromValue(o.value)) {
        const at = o.effectiveDateTime.slice(0, 10)
        const key = `${conceptCode}::${code}`
        const existing = byKey.get(key)
        if (!existing) {
          byKey.set(key, {
            conceptCode,
            family,
            code,
            label: answerLabel(answerSet, code),
            firstSeen: at,
            lastSeen: at,
            count: 1,
            lastEncounterId: o.encounterId,
          })
        } else {
          existing.count += 1
          if (at < existing.firstSeen) existing.firstSeen = at
          if (at >= existing.lastSeen) {
            existing.lastSeen = at
            existing.lastEncounterId = o.encounterId
          }
        }
      }
    }
  }

  const familyOrder: Record<PatientHistoryItem['family'], number> = {
    medical: 0,
    surgical: 1,
    family: 2,
    obstetric: 3,
    habitus: 4,
  }

  return [...byKey.values()].sort((a, b) =>
    familyOrder[a.family] !== familyOrder[b.family]
      ? familyOrder[a.family] - familyOrder[b.family]
      : a.lastSeen !== b.lastSeen
        ? a.lastSeen < b.lastSeen
          ? 1
          : -1
        : a.label.localeCompare(b.label, 'fr'),
  )
}
