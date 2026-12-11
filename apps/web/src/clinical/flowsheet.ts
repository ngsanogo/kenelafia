import type { Encounter, Observation } from '@kenelafia/domain/entities'
import { CONCEPTS, answerLabel, getAnswer, getConcept } from './registry'
import { conceptShortLabel } from './conceptNames'

/**
 * Flowsheet matrix (visits × concepts). Pure assembly; row order follows concept registry.
 */

interface FlowsheetColumn {
  encounterId: string
  date: string // 'YYYY-MM-DD'
  gaLabel?: string // e.g. "24 wk + 2 d"
  gaDays?: number // frozen gestational age (days) → real curve x-axis (≠ visit index)
  typeLabel?: string
}

export interface FlowsheetRow {
  conceptCode: string
  label: string
  unit?: string
  graphable: boolean
  cells: (CellValue | undefined)[] // aligned to columns
}

interface CellValue {
  display: string
  numeric?: number // for the charts
}

export interface Flowsheet {
  columns: FlowsheetColumn[]
  rows: FlowsheetRow[]
}

function gaLabelFromDays(days?: number): string | undefined {
  if (days == null) return undefined
  return `${Math.floor(days / 7)} SA + ${days % 7} j`
}

/** Coded cell: label plus ICD-10 when present (report/coder-readable). */
function codedDisplay(answerSet: string, code: string): string {
  const icd10 = getAnswer(answerSet, code)?.icd10
  const label = answerLabel(answerSet, code)
  return icd10 ? `${label} · ${icd10}` : label
}

function cellValue(obs: Observation): CellValue {
  const concept = getConcept(obs.conceptCode)
  if (concept?.valueType === 'code' && concept.answerSet) {
    if (Array.isArray(obs.value)) {
      return { display: obs.value.map((c) => codedDisplay(concept.answerSet!, String(c))).join(', ') }
    }
    return { display: codedDisplay(concept.answerSet, String(obs.value)) }
  }
  if (concept?.valueType === 'boolean') return { display: obs.value ? 'Oui' : 'Non' }
  const numeric = typeof obs.value === 'number' ? obs.value : undefined
  return { display: obs.value == null ? '—' : String(obs.value), numeric }
}

const CONCEPT_ORDER = new Map(CONCEPTS.map((c, i) => [c.code, i]))

/** Builds flowsheet from provided visits and ACTIVE Observations. */
export function buildFlowsheet(encounters: Encounter[], observations: Observation[]): Flowsheet {
  // Cancelled visits keep observations but must not chart (same rule as vitalsSeries).
  const columns = [...encounters]
    .filter((e) => e.status !== 'cancelled')
    .sort((a, b) => {
      if (a.periodStart !== b.periodStart) return a.periodStart < b.periodStart ? -1 : 1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    .map((e) => ({
      encounterId: e.id,
      date: e.periodStart.slice(0, 10),
      gaLabel: gaLabelFromDays(e.gestationalAgeDays),
      gaDays: e.gestationalAgeDays,
      typeLabel: e.type.text,
    }))
  const colIndex = new Map(columns.map((c, i) => [c.encounterId, i]))

  const byConcept = new Map<string, (CellValue | undefined)[]>()
  for (const obs of observations) {
    if (obs.derived) continue
    if (obs.status === 'entered-in-error') continue
    const ci = colIndex.get(obs.encounterId)
    if (ci == null) continue
    const row =
      byConcept.get(obs.conceptCode) ?? new Array<CellValue | undefined>(columns.length).fill(undefined)
    row[ci] = cellValue(obs)
    byConcept.set(obs.conceptCode, row)
  }

  const rows: FlowsheetRow[] = [...byConcept.entries()]
    .map(([conceptCode, cells]) => {
      const concept = getConcept(conceptCode)
      return {
        conceptCode,
        label: concept ? conceptShortLabel(concept) : conceptCode,
        unit: concept?.unit,
        graphable: cells.some((c) => c?.numeric != null),
        cells,
      }
    })
    .sort(
      (a, b) => (CONCEPT_ORDER.get(a.conceptCode) ?? 999) - (CONCEPT_ORDER.get(b.conceptCode) ?? 999),
    )

  return { columns, rows }
}
