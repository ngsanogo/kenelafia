import {
  FHIR_PATIENT_SEARCH_PARAMS,
  FHIR_READ_RESOURCE_TYPES,
  type FhirReadResourceType,
} from './types.js'

/** FHIR R4 requires `date`; fixed so two fetches of the same statement compare equal. */
const CAPABILITY_DATE = '2026-10-10'

const DOCUMENTATION =
  'Read-only projection of the facility record; no write, no ingestion. Resources do not assert ' +
  'the written profile (no meta.profile) and carry no candidate mapping (ICD-10, LOINC, CVX, ' +
  'ICHI). No patient id travels in a URL except as the id of the resource read: a search names ' +
  'its patient in a form-encoded POST to [type]/_search, a patient export names its patients in ' +
  'a Parameters resource POSTed to Patient/$export. Search parameters other than those listed are ' +
  'refused. $export answers synchronously with NDJSON, by pages of X-FHIR-Export-Limit ' +
  'resources; when more remains, X-FHIR-Export-Truncated is true and X-FHIR-Export-Next-Cursor ' +
  'names the next page, asked for with _cursor in a Parameters resource POSTed to $export (a ' +
  'cursor names a record, so it is refused in a URL).'

export function buildCapabilityStatement(
  baseUrl: string,
  types: readonly FhirReadResourceType[] = FHIR_READ_RESOURCE_TYPES,
) {
  return {
    resourceType: 'CapabilityStatement',
    status: 'active',
    date: CAPABILITY_DATE,
    kind: 'instance',
    fhirVersion: '4.0.1',
    format: ['json'],
    implementation: { description: 'Facility record, read-only FHIR R4', url: baseUrl },
    rest: [
      {
        mode: 'server',
        documentation: DOCUMENTATION,
        resource: types.map((type) => ({
          type,
          interaction: [{ code: 'read' }, { code: 'search-type' }],
          searchParam: [
            ...FHIR_PATIENT_SEARCH_PARAMS[type].map((name) => ({
              name,
              type: name === '_id' ? 'token' : 'reference',
            })),
            { name: '_count', type: 'number' },
          ],
          ...(type === 'Patient'
            ? {
                operation: [
                  {
                    name: 'export',
                    definition: 'http://hl7.org/fhir/uv/bulkdata/OperationDefinition/patient-export',
                  },
                ],
              }
            : {}),
        })),
        operation: [
          { name: 'export', definition: 'http://hl7.org/fhir/uv/bulkdata/OperationDefinition/export' },
        ],
      },
    ],
  }
}
