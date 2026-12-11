/** Shared FHIR R4 projection shapes used by the boundary builders. */

export interface FhirCoding {
  system?: string
  code?: string
  display?: string
}
export interface FhirCodeableConcept {
  coding?: FhirCoding[]
  text?: string
}
export interface FhirReference {
  reference: string
}
export interface FhirExtension {
  url: string
  valueString?: string
  valueDate?: string
  valueCode?: string
  valueDateTime?: string
  valueReference?: FhirReference
  extension?: FhirExtension[] // COMPOSITE extension (sub-extensions), e.g. fieldMeta per field
}

export interface FhirResource {
  resourceType: string
  id: string
  meta?: { versionId?: string; lastUpdated?: string }
  extension?: FhirExtension[]
  [k: string]: unknown
}

export interface FhirBundleEntry {
  fullUrl: string
  resource: FhirResource
  request: { method: 'PUT'; url: string }
}
export interface FhirBundle {
  resourceType: 'Bundle'
  type: 'transaction'
  meta: { profile: string[] }
  entry: FhirBundleEntry[]
}

/**
 * FHIR PROJECTION options. `emitStandardDiagnosisCodes` (barrier 1.9): `false` when the clinical
 * content pack is not clinician-validated → the CANDIDATE ICD-10 code is withheld (LOCAL code + FR
 * label remain: care content preserved). Default `true`; only export boundaries
 * (`repo/fhirExport`, `repo/researchExport`) close the barrier. See `clinical/diagnosisDisclosure`.
 */
export interface FhirProjectionOptions {
  emitStandardDiagnosisCodes?: boolean
  /**
   * Emit the CANDIDATE parallel codings of external terminologies — CVX on vaccines, ICHI on
   * performed acts? Every such mapping in the catalogues is a candidate
   * until a clinician signs the content pack (§7), exactly like the ICD-10 crosswalk, so export
   * boundaries close it with the same state (`repo/fhirExport`). The LOCAL code always stays: the
   * care content is preserved, only the external claim waits. Default `true`, as above.
   */
  emitCandidateCodings?: boolean
}
