import { CDM_SPECS, type CdmFieldSpec } from './spec.js'
import { CDM_TABLE, type CdmTableName } from './cdm.js'
import { CDM_VERSION } from './vocabulary.js'

/**
 * Published data dictionary for the OMOP CDM 5.4 tables this product emits.
 * Generated from `spec.ts` (the same SSOT conformance and CSV column order use).
 */

export interface DictionaryField {
  name: string
  type: CdmFieldSpec['type']
  required: boolean
  primaryKey: boolean
  maxLen?: number
}

export interface DictionaryTable {
  table: CdmTableName
  fields: DictionaryField[]
}

export interface OmopDataDictionary {
  cdmVersion: string
  generatedFrom: 'packages/omop-cdm/src/spec.ts'
  tables: DictionaryTable[]
}

export function buildOmopDataDictionary(): OmopDataDictionary {
  const tables = (Object.keys(CDM_SPECS) as CdmTableName[]).map((table) => ({
    table,
    fields: CDM_SPECS[table].fields.map((f) => ({
      name: f.name,
      type: f.type,
      required: f.required,
      primaryKey: Boolean(f.primaryKey),
      ...(f.maxLen != null ? { maxLen: f.maxLen } : {}),
    })),
  }))
  return {
    cdmVersion: CDM_VERSION,
    generatedFrom: 'packages/omop-cdm/src/spec.ts',
    tables,
  }
}

/** Markdown data dictionary for docs/ and warehouse onboarding. */
export function formatOmopDataDictionaryMarkdown(
  dict: OmopDataDictionary = buildOmopDataDictionary(),
): string {
  const lines: string[] = [
    '# OMOP CDM data dictionary (Kenelafia export)',
    '',
    `CDM version: **${dict.cdmVersion}**.`,
    '',
    'This dictionary describes the CSV tables produced by the product OMOP export',
    '(`@kenelafia/omop-cdm`). It is generated from `spec.ts` — the same field list',
    'conformance and CSV serialisation use. It is **not** the full OHDSI CDM;',
    'only the tables this product emits.',
    '',
    `Source of truth: \`${dict.generatedFrom}\`.`,
    '',
    'Standard `*_concept_id` values leave as `0` (No matching concept) until warehouse',
    'load resolves them against open vocabulary packs.',
    '',
  ]

  for (const t of dict.tables) {
    lines.push(`## \`${t.table}\``, '')
    lines.push('| Column | Type | Required | PK | Max length |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const f of t.fields) {
      lines.push(
        `| \`${f.name}\` | ${f.type} | ${f.required ? 'yes' : ''} | ${f.primaryKey ? 'yes' : ''} | ${f.maxLen ?? ''} |`,
      )
    }
    lines.push('')
  }

  lines.push('## Table set', '')
  for (const name of Object.values(CDM_TABLE)) {
    lines.push(`- \`${name}\``)
  }
  lines.push('')
  return lines.join('\n')
}
