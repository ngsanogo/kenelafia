import { describe, expect, it } from 'vitest'
import { NAMESPACE_ROOT } from '@kenelafia/api-contract'
import { IDENTIFIER_SYSTEM } from '@kenelafia/core/identifier'
import { CODE_SYSTEM, EXTENSION, FHIR_BASE, identifierSystemUri } from './namespace'

/** HL7's own code systems, which `CODE_SYSTEM` lists beside the product's for the projectors. */
const HL7_TERMINOLOGY = 'http://terminology.hl7.org/CodeSystem/'

describe('FHIR namespace', () => {
  it('coins every code system, extension and identifier system under the one root', () => {
    expect(FHIR_BASE).toBe(`${NAMESPACE_ROOT}/fhir`)
    const coined = [
      ...Object.values(CODE_SYSTEM),
      ...Object.values(EXTENSION),
      ...Object.values(IDENTIFIER_SYSTEM).map((system) => identifierSystemUri(system, 'site-a')),
    ].filter((uri) => !uri.startsWith(HL7_TERMINOLOGY))
    expect(coined.length).toBeGreaterThan(20)
    for (const uri of coined) expect(uri.startsWith(`${FHIR_BASE}/`), uri).toBe(true)
    expect(new Set(coined).size).toBe(coined.length)
  })
})
