import { CODE_SYSTEM } from './fhir/namespace'

/** FHIR-mappable clinical coding (CodeableConcept multi-coding). */
export interface Coding {
  system: string
  code: string
  display?: string
}

export interface CodeableConcept {
  coding: Coding[] // [0] = local reference code; following = standards (LOINC/SNOMED)
  text?: string // displayed FR label
}

/**
 * Canonical URL FROZEN from now on (sync requirement: the FHIR mapping must not
 * change at every iteration). System of local concepts — SSOT in fhir/namespace.
 */
export const LOCAL_CODE_SYSTEM = CODE_SYSTEM.local

/** Builds a CodeableConcept from a local code + FR label (+ optional standard codings). */
export function localConcept(code: string, text: string, extra: Coding[] = []): CodeableConcept {
  return { coding: [{ system: LOCAL_CODE_SYSTEM, code, display: text }, ...extra], text }
}

/** Scalar local code of a CodeableConcept (durable indexed key of Observations). */
export function localCodeOf(concept: CodeableConcept): string | undefined {
  return concept.coding.find((c) => c.system === LOCAL_CODE_SYSTEM)?.code ?? concept.coding[0]?.code
}

/**
 * A single controlled-vocabulary token: a local concept code (`GROSSESSE-NORMALE`), an ICD-10 code
 * (`U99.0`), a LOINC (`8310-5`). One run of code characters, no whitespace, no punctuation a
 * sentence carries.
 *
 * This is a SAFETY boundary, not a mere format check: it is the last gate before a
 * terminologist-supplied `UncodedTerm.assignedCode` becomes an EXPORTED value. A
 * code that fails it is refused rather than emitted, so a free-text sentence fat-fingered into the
 * code field can never cross the research boundary and undo the de-identification invariant.
 */
export function isConceptCodeLike(code: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(code)
}
