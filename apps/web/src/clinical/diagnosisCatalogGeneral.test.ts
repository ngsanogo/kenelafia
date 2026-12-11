import { describe, expect, it } from 'vitest'
import {
  getConcept,
  getValueSet,
  isDiagnosisConcept,
  diagnosisCodesSupplied,
  diagnosisIcd10,
  allDiagnosisAnswers,
  allDiagnosisPicks,
  validateContentPack,
} from './registry'
import { GENERAL_DIAGNOSIS_CONCEPT_CODE, VS_DIAGNOSTIC_GENERAL } from './diagnosisCatalogGeneral'

describe('General diagnosis catalog — registration & integrity', () => {
  it('registers the general diagnosis concept as a searchable coded diagnosis', () => {
    const concept = getConcept(GENERAL_DIAGNOSIS_CONCEPT_CODE)
    expect(concept).toBeDefined()
    expect(concept?.valueType).toBe('code')
    expect(concept?.isDiagnosis).toBe(true)
    expect(concept?.searchable).toBe(true)
    expect(concept?.answerSet).toBe(VS_DIAGNOSTIC_GENERAL)
  })

  it('provides a broad value set (primary-care coverage)', () => {
    const vs = getValueSet(VS_DIAGNOSTIC_GENERAL)
    expect(vs).toBeDefined()
    expect(vs!.answers.length).toBeGreaterThanOrEqual(120)
  })

  it('every answer has a label and sits in a declared group, except the escape hatch', () => {
    const vs = getValueSet(VS_DIAGNOSTIC_GENERAL)!
    const groups = new Set((vs.groups ?? []).map((g) => g.code))
    expect(groups.size).toBeGreaterThan(10)
    expect(vs.answers.filter((a) => a.frLabel.trim() === '').map((a) => a.code)).toEqual([])
    // The way out of the list belongs to no group: the picker shows it last, under "Autres".
    expect(vs.answers.filter((a) => !groups.has(a.group ?? '')).map((a) => a.code)).toEqual([
      'HORS-LISTE',
    ])
    expect(vs.answers.find((a) => a.code === 'HORS-LISTE')?.group).toBeUndefined()
  })

  it('every declared group lists at least one answer', () => {
    const vs = getValueSet(VS_DIAGNOSTIC_GENERAL)!
    const used = new Set(vs.answers.map((a) => a.group))
    for (const g of vs.groups ?? []) expect(used.has(g.code), g.code).toBe(true)
  })

  it('answer codes and labels are unique within the set', () => {
    const vs = getValueSet(VS_DIAGNOSTIC_GENERAL)!
    const codes = vs.answers.map((a) => a.code)
    const labels = vs.answers.map((a) => a.frLabel)
    expect(new Set(codes).size).toBe(codes.length)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('ships no ICD-10 code: the local code is the whole identity of a diagnosis', () => {
    const vs = getValueSet(VS_DIAGNOSTIC_GENERAL)!
    expect(vs.answers.filter((a) => a.icd10 !== undefined).map((a) => a.code)).toEqual([])
    expect(diagnosisIcd10(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'DIABETE-TYPE-2')).toBeUndefined()
    expect(diagnosisCodesSupplied()).toBe(false)
  })

  it('flags diagnosis concepts (SSOT) and not ordinary clinical concepts', () => {
    expect(isDiagnosisConcept(GENERAL_DIAGNOSIS_CONCEPT_CODE)).toBe(true)
    expect(isDiagnosisConcept('poids')).toBe(false)
    expect(isDiagnosisConcept('motif-consultation')).toBe(false)
  })

  it('keeps the whole signed content pack valid (no duplicates, unknown groups or ICD-10 codes)', () => {
    expect(validateContentPack()).toEqual([])
  })

  it('exposes obstetric and general answers through allDiagnosisAnswers (cohort SSOT)', () => {
    const all = allDiagnosisAnswers()
    expect(all.some((a) => a.code === 'PALUDISME')).toBe(true)
    expect(all.some((a) => a.code === 'PREECLAMPSIE')).toBe(true)
    expect(all.length).toBeGreaterThan(150)
  })

  it('pairs every diagnosis answer with its owning concept for Condition recording', () => {
    const picks = allDiagnosisPicks()
    const palu = picks.find((p) => p.answer.code === 'PALUDISME')
    expect(palu?.conceptCode).toBe(GENERAL_DIAGNOSIS_CONCEPT_CODE)
    // One pick per (concept, code): no pair twice.
    const pairs = picks.map((p) => `${p.conceptCode}|${p.answer.code}`)
    expect(new Set(pairs).size).toBe(pairs.length)
  })

  it('keeps a local code two catalogs share, once per catalog, each with its own label', () => {
    const urinary = allDiagnosisPicks().filter((p) => p.answer.code === 'INFECTION-URINAIRE')
    expect(urinary.map((p) => p.answer.frLabel).sort()).toEqual([
      'Infection urinaire',
      'Infection urinaire et grossesse',
    ])
    expect(new Set(urinary.map((p) => p.conceptCode)).size).toBe(2)
    // The cohort picker still lists the code once: a criterion matches it in either catalog.
    expect(allDiagnosisAnswers().filter((a) => a.code === 'INFECTION-URINAIRE')).toHaveLength(1)
  })
})
