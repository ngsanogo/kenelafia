import { describe, expect, it } from 'vitest'
import { PROGRAM_CATALOG } from './catalog'
import { getConcept } from './registry'
import { flattenFields } from '@/forms/engine'
import type { FormItem } from '@kenelafia/domain/forms'

/**
 * Every program form must require a coded diagnosis: narrative-only conclusions export empty (`clinicalFacts`
 * drops strings). Walks `PROGRAM_CATALOG` so new programs inherit the rule.
 */

interface FormUnderTest {
  programId: string
  fields: FormItem[]
}

const FORMS: FormUnderTest[] = PROGRAM_CATALOG.map((p) => ({
  programId: p.id,
  fields: flattenFields(p.form),
}))

function conceptsOf(fields: FormItem[], predicate: (code: string) => boolean): FormItem[] {
  return fields.filter((f) => f.conceptCode && predicate(f.conceptCode))
}

const isCodedDiagnosis = (code: string) => getConcept(code)?.isDiagnosis === true
const isNarrativeDiagnosis = (code: string) => getConcept(code)?.isNarrativeDiagnosis === true

describe('every form concludes on a coded diagnosis', () => {
  it('covers the whole program catalog (the sweep is not vacuous)', () => {
    expect(FORMS.length).toBe(PROGRAM_CATALOG.length)
    expect(FORMS.some((f) => conceptsOf(f.fields, isCodedDiagnosis).length > 0)).toBe(true)
  })

  for (const { programId, fields } of FORMS) {
    const coded = conceptsOf(fields, isCodedDiagnosis)
    const narrative = conceptsOf(fields, isNarrativeDiagnosis)

    if (coded.length === 0) {
      // No diagnosis fields OK; narrative-only diagnosis is not (invisible to research export).
      it(`${programId}: captures no narrative diagnosis without a coded one`, () => {
        expect(narrative.map((f) => f.conceptCode)).toEqual([])
      })
      continue
    }

    it(`${programId}: requires the coded diagnosis`, () => {
      expect(coded.some((f) => f.required === true)).toBe(true)
    })

    it(`${programId}: never requires a narrative diagnosis instead`, () => {
      expect(narrative.filter((f) => f.required === true).map((f) => f.conceptCode)).toEqual([])
    })
  }
})
