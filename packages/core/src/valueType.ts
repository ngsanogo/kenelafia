/**
 * SINGLE canonical enum of Observation value types, so all code (form engine, storage, FHIR
 * export) speaks the same vocabulary.
 */
export type ValueType =
  | 'quantity' // numeric + unit (UCUM)
  | 'integer' // integer without unit
  | 'string' // free text
  | 'boolean' // yes/no
  | 'code' // coded value (CodeableConcept)
  | 'dateTime' // date/time (partial precision accepted)

/** Mapping ValueType → FHIR Observation.value[x] key. */
export const FHIR_VALUE_KEY: Record<ValueType, string> = {
  quantity: 'valueQuantity',
  integer: 'valueInteger',
  string: 'valueString',
  boolean: 'valueBoolean',
  code: 'valueCodeableConcept',
  dateTime: 'valueDateTime',
}
