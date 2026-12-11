import type { CdmExport, CdmTableName } from './cdm.js'
import { CDM_TABLE } from './cdm.js'
import { CDM_SPECS } from './spec.js'

/**
 * OMOP CDM export → CSV (one file per table). NULL = empty field; column order from `spec.ts`.
 */

/**
 * Escape a CSV cell (structure + formula-injection). Local copy of `packages/core/src/csv.ts`
 * so this package has no runtime dependency on `@kenelafia/core`.
 */
export function csvField(s: string): string {
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded
}

/** Renders a cell value: null/undefined → empty; otherwise raw string (CDM values = string|number). */
function cell(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return csvField(v)
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') {
    return csvField(String(v))
  }
  return csvField(JSON.stringify(v)) // should never happen (strict CDM types)
}

/** Serializes a table (row array) to CSV per spec column order. */
export function cdmTableToCsv(table: CdmTableName, rows: Record<string, unknown>[]): string {
  const cols = CDM_SPECS[table].fields.map((f) => f.name)
  const lines = [cols.join(',')]
  for (const row of rows) {
    lines.push(cols.map((c) => cell(row[c])).join(','))
  }
  return lines.join('\n') + '\n'
}

export interface CdmCsvFile {
  filename: string
  content: string
  type: string
}

/** Produces one CSV file per export table (empty tables included: header only, traceability). */
export function cdmExportToCsvFiles(exp: CdmExport): CdmCsvFile[] {
  const rowsByTable: Record<CdmTableName, Record<string, unknown>[]> = {
    [CDM_TABLE.cdmSource]: exp.cdm_source as unknown as Record<string, unknown>[],
    [CDM_TABLE.person]: exp.person as unknown as Record<string, unknown>[],
    [CDM_TABLE.observationPeriod]: exp.observation_period as unknown as Record<string, unknown>[],
    [CDM_TABLE.visitOccurrence]: (exp.visit_occurrence ?? []) as unknown as Record<string, unknown>[],
    [CDM_TABLE.conditionOccurrence]: (exp.condition_occurrence ?? []) as unknown as Record<
      string,
      unknown
    >[],
    [CDM_TABLE.measurement]: (exp.measurement ?? []) as unknown as Record<string, unknown>[],
    [CDM_TABLE.clinicalObservation]: (exp.observation ?? []) as unknown as Record<string, unknown>[],
    [CDM_TABLE.drugExposure]: (exp.drug_exposure ?? []) as unknown as Record<string, unknown>[],
    [CDM_TABLE.procedureOccurrence]: (exp.procedure_occurrence ?? []) as unknown as Record<
      string,
      unknown
    >[],
  }
  return (Object.keys(rowsByTable) as CdmTableName[]).map((table) => ({
    filename: `${table}.csv`,
    content: cdmTableToCsv(table, rowsByTable[table]),
    type: 'text/csv',
  }))
}
