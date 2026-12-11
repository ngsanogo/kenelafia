import { describe, expect, it } from 'vitest'
import { FHIR_PATIENT_SEARCH_PARAMS, FHIR_READ_RESOURCE_TYPES } from './types.js'
import { buildCapabilityStatement } from './capability.js'

describe('buildCapabilityStatement', () => {
  const cap = buildCapabilityStatement('https://example.test/api/v1/fhir/R4')
  const rest = cap.rest[0]

  it('carries the elements FHIR R4 requires of a CapabilityStatement', () => {
    expect(cap).toMatchObject({
      status: 'active',
      kind: 'instance',
      fhirVersion: '4.0.1',
      format: ['json'],
    })
    expect(cap.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('declares read and search-type, with exactly the search parameters the routes accept', () => {
    expect(rest.resource).toHaveLength(FHIR_READ_RESOURCE_TYPES.length)
    for (const r of rest.resource) {
      expect(r.interaction.map((i) => i.code)).toEqual(['read', 'search-type'])
      expect(r.searchParam.map((p) => p.name)).toEqual([...FHIR_PATIENT_SEARCH_PARAMS[r.type], '_count'])
    }
  })

  it('declares the system export and the patient export', () => {
    expect(rest.operation).toEqual([
      { name: 'export', definition: 'http://hl7.org/fhir/uv/bulkdata/OperationDefinition/export' },
    ])
    const patient = rest.resource.find((r) => r.type === 'Patient')
    expect(patient?.operation).toEqual([
      {
        name: 'export',
        definition: 'http://hl7.org/fhir/uv/bulkdata/OperationDefinition/patient-export',
      },
    ])
  })

  it('says a patient id never travels in a URL but as the id read', () => {
    expect(rest.documentation).toContain('No patient id travels in a URL')
    expect(rest.documentation).toContain('POST to [type]/_search')
  })
})
