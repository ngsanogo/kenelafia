import { describe, expect, it } from 'vitest'
import { CDM_SPECS } from './spec.js'
import {
  EUNOMIA_CDM_5_4_ONLY_FIELDS,
  EUNOMIA_GIBLEED_5_3_FIELD_ALIASES,
  EUNOMIA_GIBLEED_5_3_HEADERS,
} from './eunomiaHeaders.js'
import type { CdmTableName } from './cdm.js'

describe('Eunomia GiBleed 5.3 headers ↔ our CDM 5.4 export fields', () => {
  it('covers every table we export', () => {
    for (const table of Object.keys(CDM_SPECS) as CdmTableName[]) {
      expect(EUNOMIA_GIBLEED_5_3_HEADERS[table], table).toBeDefined()
    }
  })

  it.each(Object.keys(CDM_SPECS) as CdmTableName[])(
    '%s: every field is in GiBleed, aliased, or a known CDM 5.4 addition',
    (table) => {
      const gibleed = new Set((EUNOMIA_GIBLEED_5_3_HEADERS[table] ?? []).map((h) => h.toLowerCase()))
      const aliases = EUNOMIA_GIBLEED_5_3_FIELD_ALIASES[table] ?? {}
      const only54 = new Set(EUNOMIA_CDM_5_4_ONLY_FIELDS[table] ?? [])
      const missing: string[] = []
      for (const field of CDM_SPECS[table].fields) {
        if (only54.has(field.name)) continue
        const alias = aliases[field.name]
        const key = (alias ?? field.name).toLowerCase()
        if (!gibleed.has(key)) missing.push(field.name)
      }
      expect(missing, `${table} fields absent from GiBleed without an alias/5.4 allowlist`).toEqual([])
    },
  )
})
