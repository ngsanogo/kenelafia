import { describe, expect, it } from 'vitest'
import { CDM_TABLE } from './cdm.js'
import { buildOmopDataDictionary, formatOmopDataDictionaryMarkdown } from './dictionary.js'

describe('OMOP data dictionary', () => {
  it('lists every exported CDM table with at least one field', () => {
    const dict = buildOmopDataDictionary()
    const names = new Set(dict.tables.map((t) => t.table))
    for (const table of Object.values(CDM_TABLE)) {
      expect(names.has(table), `missing ${table}`).toBe(true)
    }
    for (const t of dict.tables) {
      expect(t.fields.length).toBeGreaterThan(0)
    }
  })

  it('formats markdown that names the CDM version and person table', () => {
    const md = formatOmopDataDictionaryMarkdown()
    expect(md).toContain('CDM version:')
    expect(md).toContain('`person`')
    expect(md).toContain('`visit_occurrence`')
    expect(md).toContain('`procedure_occurrence`')
  })
})
