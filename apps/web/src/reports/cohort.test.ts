import { describe, expect, it } from 'vitest'
import { buildCohortPreview, hasCriteria, matchesCohort, type CohortSubject } from './cohort'

function subject(over: Partial<CohortSubject> = {}): CohortSubject {
  return {
    ageYears: 28,
    gender: 'female',
    pregnancyStatuses: ['ongoing'],
    diagnosisCodes: [],
    presentConcepts: [],
    allergenCodes: [],
    historyCodes: [],
    researchEligible: true,
    ...over,
  }
}

describe('cohort engine — selection (pure)', () => {
  it('no criteria set ⇒ everyone matches', () => {
    expect(hasCriteria({})).toBe(false)
    expect(matchesCohort(subject(), {})).toBe(true)
  })

  it('age bounds (inclusive)', () => {
    expect(matchesCohort(subject({ ageYears: 18 }), { ageMin: 18, ageMax: 35 })).toBe(true)
    expect(matchesCohort(subject({ ageYears: 17 }), { ageMin: 18 })).toBe(false)
    expect(matchesCohort(subject({ ageYears: 36 }), { ageMax: 35 })).toBe(false)
    expect(matchesCohort(subject({ ageYears: undefined }), { ageMin: 18 })).toBe(false) // unknown age excluded
  })

  it('gender and pregnancy status', () => {
    expect(matchesCohort(subject({ gender: 'male' }), { gender: 'female' })).toBe(false)
    // All AdministrativeGender codes are selectable criteria (incl. unknown/other).
    expect(matchesCohort(subject({ gender: 'unknown' }), { gender: 'unknown' })).toBe(true)
    expect(matchesCohort(subject({ gender: 'other' }), { gender: 'unknown' })).toBe(false)
    expect(
      matchesCohort(subject({ pregnancyStatuses: ['completed'] }), { pregnancyStatus: 'ongoing' }),
    ).toBe(false)
    expect(
      matchesCohort(subject({ pregnancyStatuses: ['completed'] }), { pregnancyStatus: 'any' }),
    ).toBe(true)
    expect(matchesCohort(subject({ pregnancyStatuses: [] }), { pregnancyStatus: 'any' })).toBe(false)
  })

  it('diagnosis (OR across codes) and observation presence', () => {
    const s = subject({ diagnosisCodes: ['PREECLAMPSIE'], presentConcepts: ['taux-hemoglobine'] })
    expect(matchesCohort(s, { diagnosisCodes: ['ANEMIE-GROSSESSE', 'PREECLAMPSIE'] })).toBe(true)
    expect(matchesCohort(s, { diagnosisCodes: ['ECLAMPSIE'] })).toBe(false)
    expect(matchesCohort(s, { presentConcept: 'taux-hemoglobine' })).toBe(true)
    expect(matchesCohort(s, { presentConcept: 'serologie-vih' })).toBe(false)
  })

  it('allergen (OR across codes) — patient allergic to any one of the codes', () => {
    const s = subject({ allergenCodes: ['PENICILLINE', 'ARACHIDE'] })
    expect(matchesCohort(s, { allergenCodes: ['PENICILLINE'] })).toBe(true)
    expect(matchesCohort(s, { allergenCodes: ['SULFAMIDES', 'ARACHIDE'] })).toBe(true) // OR
    expect(matchesCohort(s, { allergenCodes: ['LATEX'] })).toBe(false)
    expect(matchesCohort(subject({ allergenCodes: [] }), { allergenCodes: ['PENICILLINE'] })).toBe(false)
  })

  it('coded history (OR) — namespaced (family history ≠ personal history)', () => {
    const s = subject({ historyCodes: ['DIABETE_FAM', 'HTA_CHRONIQUE'] })
    expect(matchesCohort(s, { historyCodes: ['DIABETE_FAM'] })).toBe(true) // family hx
    expect(matchesCohort(s, { historyCodes: ['DIABETE'] })).toBe(false) // personal diabetes ≠ family
    expect(matchesCohort(s, { historyCodes: ['CANCER', 'HTA_CHRONIQUE'] })).toBe(true) // OR
  })

  it('combined criteria (logical AND)', () => {
    const s = subject({
      ageYears: 30,
      gender: 'female',
      diagnosisCodes: ['PREECLAMPSIE'],
      allergenCodes: ['PENICILLINE'],
      historyCodes: ['DIABETE_FAM'],
    })
    expect(matchesCohort(s, { ageMin: 18, gender: 'female', diagnosisCodes: ['PREECLAMPSIE'] })).toBe(
      true,
    )
    expect(matchesCohort(s, { allergenCodes: ['PENICILLINE'], historyCodes: ['DIABETE_FAM'] })).toBe(
      true,
    )
    // AND: allergen matches but history absent → rejected.
    expect(matchesCohort(s, { allergenCodes: ['PENICILLINE'], historyCodes: ['CANCER'] })).toBe(false)
    expect(matchesCohort(s, { ageMin: 40, diagnosisCodes: ['PREECLAMPSIE'] })).toBe(false)
  })

  it('hasCriteria detects the new coded criteria', () => {
    expect(hasCriteria({ allergenCodes: ['PENICILLINE'] })).toBe(true)
    expect(hasCriteria({ historyCodes: ['DIABETE_FAM'] })).toBe(true)
    expect(hasCriteria({ allergenCodes: [], historyCodes: [] })).toBe(false)
  })
})

describe('cohort engine — aggregate preview (cross-checked against consent)', () => {
  it('separates matching, exportable (consenting) and excluded for lack of consent', () => {
    const subjects = [
      subject({ ageYears: 25, researchEligible: true }), // match + consent
      subject({ ageYears: 30, researchEligible: false }), // match, NO consent
      subject({ ageYears: 15, researchEligible: true }), // outside the age criterion
    ]
    const preview = buildCohortPreview(subjects, { ageMin: 18 })
    expect(preview.matching).toBe(2)
    expect(preview.eligible).toBe(1) // only the consenting subject is exportable
    expect(preview.excludedNoConsent).toBe(1)
  })

  it('exposes counts only (no identity in the output)', () => {
    const preview = buildCohortPreview([subject()], {})
    expect(Object.keys(preview).sort()).toEqual([
      'criteria',
      'eligible',
      'excludedNoConsent',
      'matching',
    ])
    // Counts + criteria only — never a patient.
    expect(typeof preview.matching).toBe('number')
  })
})
