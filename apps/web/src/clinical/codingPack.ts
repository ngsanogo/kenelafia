import type { AnswerDef, ValueSetDef } from './types'

/**
 * OPERATOR CODING PACK — the one way an ICD-10 code reaches a diagnosis answer.
 *
 * The diagnosis catalogues identify a diagnosis by its local answer code and carry no ICD-10 code:
 * the classification belongs to WHO, and its codes paired with diagnoses are not the project's to
 * distribute. An operator who holds the right to use ICD-10 writes the codes in `coding-pack.json`
 * (shipped empty), keyed `<valueSetId>/<answerCode>`, and re-signs the clinical content pack with
 * their own key (`docs/runbooks/clinical-content-ceremony.md`). The registry applies the pack before
 * anything reads a value set, so the codes sit inside the signed fingerprint and every export path
 * reads them through `getAnswer()` / `diagnosisIcd10()`; the disclosure barrier
 * (`diagnosisDisclosure.ts`) still decides whether one may leave the workstation.
 *
 * Pure: the registry hands in the value sets and the ids of the diagnosis ones.
 */

/**
 * ICD-10 code shape: a letter, two digits, then optionally a dot and one or two digits. A format
 * check that keeps a typo out of the FHIR/OMOP export, never a claim that the code exists.
 */
export const ICD10_PATTERN = /^[A-Z][0-9]{2}(\.[0-9]{1,2})?$/

/** `{ format, v, icd10: { "<valueSetId>/<answerCode>": "<ICD-10 code>" } }`. */
const CODING_PACK_FORMAT = 'kenelafia-coding-pack'
const CODING_PACK_VERSION = 1

/** The pack's ICD-10 entries, or `null` when the file is not shaped as a coding pack. */
function icd10Entries(pack: unknown): [string, unknown][] | null {
  if (typeof pack !== 'object' || pack === null) return null
  const p = pack as { format?: unknown; v?: unknown; icd10?: unknown }
  if (p.format !== CODING_PACK_FORMAT || p.v !== CODING_PACK_VERSION) return null
  if (typeof p.icd10 !== 'object' || p.icd10 === null || Array.isArray(p.icd10)) return null
  return Object.entries(p.icd10)
}

/** Every answer the pack may annotate, under its `<valueSetId>/<answerCode>` key. */
function diagnosisAnswerKeys(
  valueSets: readonly ValueSetDef[],
  diagnosisSets: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>()
  for (const v of valueSets) {
    if (!diagnosisSets.has(v.id)) continue
    for (const a of v.answers) keys.add(`${v.id}/${a.code}`)
  }
  return keys
}

/** Why one entry cannot be applied, or `null` when it can. */
function entryProblem(key: string, code: unknown, answerKeys: ReadonlySet<string>): string | null {
  if (!answerKeys.has(key)) return `Coding pack: ${key} names no answer of a diagnosis value set`
  if (typeof code !== 'string' || !ICD10_PATTERN.test(code)) {
    return `Coding pack: malformed ICD-10 for ${key}: ${String(code)}`
  }
  return null
}

/**
 * Everything wrong with the ICD-10 channel, for the fail-closed `validateContentPack()`: a pack of
 * the wrong format or version, an entry naming no diagnosis answer, a malformed code — and a
 * catalogue that writes `icd10` itself, which would be a second, unsigned-by-the-operator way in.
 */
export function codingPackProblems(
  pack: unknown,
  valueSets: readonly ValueSetDef[],
  diagnosisSets: ReadonlySet<string>,
): string[] {
  const problems: string[] = []
  for (const v of valueSets) {
    for (const a of v.answers) {
      if (a.icd10 !== undefined) {
        problems.push(
          `ICD-10 written in the catalogue at ${v.id}/${a.code}: only the coding pack supplies one`,
        )
      }
    }
  }
  const entries = icd10Entries(pack)
  if (!entries) {
    problems.push(
      `Coding pack: expected { "format": "${CODING_PACK_FORMAT}", "v": ${CODING_PACK_VERSION}, "icd10": { … } }`,
    )
    return problems
  }
  const answerKeys = diagnosisAnswerKeys(valueSets, diagnosisSets)
  for (const [key, code] of entries) {
    const problem = entryProblem(key, code, answerKeys)
    if (problem) problems.push(problem)
  }
  return problems
}

/**
 * The value sets with `icd10` set on every diagnosis answer the pack names. An entry
 * {@link codingPackProblems} refuses is not applied: a malformed code never reaches a stored
 * `Condition`, and the problem it raises keeps the content pack from being trusted.
 */
export function applyCodingPack(
  valueSets: readonly ValueSetDef[],
  pack: unknown,
  diagnosisSets: ReadonlySet<string>,
): ValueSetDef[] {
  const entries = icd10Entries(pack)
  if (!entries || entries.length === 0) return [...valueSets]
  const answerKeys = diagnosisAnswerKeys(valueSets, diagnosisSets)
  const codes = new Map<string, string>()
  for (const [key, code] of entries) {
    if (entryProblem(key, code, answerKeys) === null) codes.set(key, code as string)
  }
  const annotate = (v: ValueSetDef, a: AnswerDef): AnswerDef => {
    const icd10 = codes.get(`${v.id}/${a.code}`)
    return icd10 ? { ...a, icd10 } : a
  }
  return valueSets.map((v) =>
    diagnosisSets.has(v.id) ? { ...v, answers: v.answers.map((a) => annotate(v, a)) } : v,
  )
}
