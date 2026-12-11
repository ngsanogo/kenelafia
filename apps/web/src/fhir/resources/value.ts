import type { Observation, ObservationValue } from '@kenelafia/domain/entities'
import type { ValueType } from '@/core/valueType'
import { FHIR_VALUE_KEY } from '@/core/valueType'
import { EXTERNAL_SYSTEM, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { localCodeOf } from '@kenelafia/domain/coding'
import { getConcept, getAnswer } from '@/clinical/registry'
import type { FhirCoding, FhirProjectionOptions } from './types'
import { answerFhirLabel } from './common'

/** FHIR value[x] from an internal datatype + value. */
export function valueToFhir(
  valueType: ValueType,
  value: ObservationValue,
  o?: Pick<Observation, 'unit' | 'unitCode' | 'code'>,
  opts?: FhirProjectionOptions,
): Record<string, unknown> {
  const key = FHIR_VALUE_KEY[valueType]
  switch (valueType) {
    case 'quantity':
      return {
        valueQuantity: {
          value,
          unit: o?.unit,
          system: o?.unitCode ? EXTERNAL_SYSTEM.ucum : undefined,
          code: o?.unitCode,
        },
      }
    case 'code': {
      // Coded answers: resolve the FR label from the value set so the bundle is SELF-DESCRIPTIVE on
      // a USB key. An unresolvable answer yields NO label rather than the raw code: a receiver
      // cannot tell a fabricated reading from a real one, and FHIR makes `display`/`text` optional
      // precisely so "no label available" can be said out loud. Deliberately does NOT go through
      // `answerLabel`, whose `?? code` fallback is right for a screen and wrong for an export.
      const conceptCode = o?.code ? localCodeOf(o.code) : undefined
      const answerSet = conceptCode ? getConcept(conceptCode)?.answerSet : undefined
      const label = (c: string): string | undefined =>
        answerSet ? answerFhirLabel(answerSet, c) : undefined
      // Answer codings: LOCAL code (internal identity) + optionally its ICD-10 code, an interop
      // annotation for research, never the index — `fhirToValue` only reads the local coding, so the
      // addition does not break round-trip. Barrier 1.9: ICD-10 is emitted only if clinical content
      // is validated (`opts.emitStandardDiagnosisCodes !== false`); local code always remains.
      const codingsFor = (c: string): FhirCoding[] => {
        const out: FhirCoding[] = [{ system: CODE_SYSTEM.valueSet, code: c, display: label(c) }]
        const icd10 = answerSet ? getAnswer(answerSet, c)?.icd10 : undefined
        if (icd10 && opts?.emitStandardDiagnosisCodes !== false) {
          out.push({ system: EXTERNAL_SYSTEM.icd10, code: icd10, display: label(c) })
        }
        return out
      }
      // Multiple answers (e.g. danger signs): multiple codings.
      if (Array.isArray(value)) {
        const labels = value.map((c) => label(String(c)))
        return {
          valueCodeableConcept: {
            coding: value.flatMap((c) => codingsFor(String(c))),
            // All or nothing: a PARTIAL text under-reports the observation. Five danger signs of
            // which one is unresolvable would read as four, which is worse than reading as none —
            // the codings carry every answer either way.
            text: labels.every((l) => l !== undefined) ? labels.join(', ') : undefined,
          },
        }
      }
      return {
        valueCodeableConcept: {
          text: label(String(value)),
          coding: codingsFor(String(value)),
        },
      }
    }
    default:
      return { [key]: value }
  }
}

/** Rebuilds internal value from FHIR value[x] (round-trip test, anti silent loss). */
export function fhirToValue(
  valueType: ValueType,
  res: Record<string, unknown>,
): ObservationValue | undefined {
  switch (valueType) {
    case 'quantity':
      return (res.valueQuantity as { value: number } | undefined)?.value
    case 'integer':
      return res.valueInteger as number
    case 'string':
      return res.valueString as string
    case 'boolean':
      return res.valueBoolean as boolean
    case 'dateTime':
      return res.valueDateTime as string
    case 'code': {
      const coding =
        (res.valueCodeableConcept as { coding?: { system?: string; code?: string }[] } | undefined)
          ?.coding ?? []
      // Read ONLY local coding (valueSet) — added standard codings (ICD-10…) are
      // interop annotations, not internal value. Without this filter, a coded diagnosis (2 codings)
      // would be wrongly read as a MULTIPLE answer.
      const local = coding.filter((c) => c.system === CODE_SYSTEM.valueSet)
      if (local.length > 1) return local.map((c) => c.code ?? '')
      return local[0]?.code
    }
  }
}
