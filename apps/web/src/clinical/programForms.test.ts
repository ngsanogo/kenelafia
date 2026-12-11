import { describe, expect, it } from 'vitest'
import { PROGRAM_CATALOG, getProgram } from './catalog'
import { GENERAL_DIAGNOSIS_CONCEPT_CODE } from './diagnosisCatalogGeneral'
import { getConcept } from './registry'
import { validateFormDefinition } from '@/forms/validate'
import { flattenFields } from '@/forms/engine'

/** Every shipped program form must pass ingestion validation; pins coded-diagnosis wiring. */

const conceptCodes = (form: (typeof PROGRAM_CATALOG)[number]['form']): string[] =>
  flattenFields(form)
    .map((f) => f.conceptCode)
    .filter((c): c is string => !!c)

describe('program forms', () => {
  it.each(PROGRAM_CATALOG.map((p) => [p.id, p] as const))(
    'form of program "%s" passes ingestion validation',
    (_id, program) => {
      expect(validateFormDefinition(program.form)).toEqual([])
    },
  )

  it('general and pediatric consultations offer the searchable coded diagnosis', () => {
    for (const id of ['general-medicine', 'pediatrics']) {
      const program = getProgram(id)!
      expect(conceptCodes(program.form)).toContain(GENERAL_DIAGNOSIS_CONCEPT_CODE)
    }
    const concept = getConcept(GENERAL_DIAGNOSIS_CONCEPT_CODE)
    expect(concept?.searchable).toBe(true)
    expect(concept?.isDiagnosis).toBe(true)
  })

  it('the obstetric coded diagnosis stays on the CPN form (not replaced)', () => {
    expect(conceptCodes(getProgram('cpn')!.form)).toContain('diagnostic-obstetrical')
  })

  it('CPN offers structured history checkboxes alongside free-text antecedents', () => {
    const codes = conceptCodes(getProgram('cpn')!.form)
    expect(codes).toContain('atcd-medicaux-codes')
    expect(codes).toContain('atcd-chirurgicaux-codes')
    expect(codes).toContain('atcd-familiaux-codes')
    expect(codes).toContain('facteurs-risque')
    expect(codes).toContain('antecedents-notables')
  })
})
