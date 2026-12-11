import { describe, expect, it } from 'vitest'
import {
  ageBand,
  kAnonymize,
  toCsv,
  toDeidentifiedFhirBundle,
  toExportRow,
  type ExportInput,
  type ExportRow,
} from './researchExport'

function row(over: Partial<ExportRow> = {}): ExportRow {
  return {
    pseudonym: 'PSN-AAAA-BBBB',
    ageBand: '25-29',
    gender: 'female',
    region: 'Sikasso',
    pregnancyStatus: 'ongoing',
    diagnoses: [],
    allergenCodes: [],
    historyCodes: [],
    ...over,
  }
}

describe('research export — generalisation', () => {
  it('age band in 5-year steps, capped at 85+, unknown when absent', () => {
    expect(ageBand(0)).toBe('0-4')
    expect(ageBand(28)).toBe('25-29')
    expect(ageBand(24)).toBe('20-24')
    expect(ageBand(90)).toBe('85+')
    expect(ageBand(undefined)).toBe('inconnu')
    expect(ageBand(-3)).toBe('inconnu')
  })

  it('toExportRow keeps only generalised fields (no identifiers)', () => {
    const input: ExportInput = {
      pseudonym: 'PSN-XYZ',
      ageYears: 31,
      gender: 'female',
      region: 'Kayes',
      pregnancyStatus: 'past',
      diagnoses: [{ code: 'PREECLAMPSIE', icd10: 'U98.1' }],
      allergenCodes: ['PENICILLINE'],
      historyCodes: ['DIABETE_FAM'],
    }
    expect(toExportRow(input)).toEqual({
      pseudonym: 'PSN-XYZ',
      ageBand: '30-34',
      gender: 'female',
      region: 'Kayes',
      pregnancyStatus: 'past',
      diagnoses: [{ code: 'PREECLAMPSIE', icd10: 'U98.1' }],
      allergenCodes: ['PENICILLINE'],
      historyCodes: ['DIABETE_FAM'],
    })
  })

  it('toExportRow: missing allergens/history → empty arrays (never undefined)', () => {
    const r = toExportRow({ pseudonym: 'PSN-0', diagnoses: [] })
    expect(r.allergenCodes).toEqual([])
    expect(r.historyCodes).toEqual([])
  })
})

describe('research export — k-anonymity', () => {
  it('suppresses quasi-identifier classes smaller than k', () => {
    const rows = [
      row({ pseudonym: 'A', region: 'Sikasso' }),
      row({ pseudonym: 'B', region: 'Sikasso' }),
      row({ pseudonym: 'C', region: 'Sikasso' }),
      row({ pseudonym: 'D', region: 'Riverville' }), // isolated class
    ]
    const res = kAnonymize(rows, 3)
    expect(res.kept).toHaveLength(3) // the 3 from Sikasso
    expect(res.kept.map((r) => r.pseudonym).sort()).toEqual(['A', 'B', 'C'])
    expect(res.suppressed).toBe(1) // D is isolated
    expect(res.minClassSize).toBe(1)
  })

  it('k = 1 suppresses nothing', () => {
    const res = kAnonymize([row({ pseudonym: 'A' }), row({ pseudonym: 'B', region: 'X' })], 1)
    expect(res.kept).toHaveLength(2)
    expect(res.suppressed).toBe(0)
  })
})

describe('research export — serialisation', () => {
  it('CSV: stable header + escaping of commas/quotes', () => {
    const csv = toCsv([
      row({
        pseudonym: 'PSN-1',
        region: 'Ségou, région',
        diagnoses: [{ code: 'ANEMIE-GROSSESSE', icd10: 'U98.0' }, { code: 'PALUDISME' }],
        allergenCodes: ['PENICILLINE', 'ARACHIDE'],
        historyCodes: ['DIABETE_FAM'],
      }),
    ])
    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe(
      'pseudonyme,tranche_age,sexe,region,statut_grossesse,diagnostics,diagnostics_cim10,allergenes,antecedents_codes',
    )
    expect(lines[1]).toContain('"Ségou, région"') // comma → field wrapped in quotes
    expect(lines[1]).toContain('PSN-1')
    // Every diagnosis by its local code; the ICD-10 column holds only the codes the pack supplied.
    expect(lines[1]).toContain(',ANEMIE-GROSSESSE;PALUDISME,U98.0,')
    expect(lines[1]).toContain('PENICILLINE;ARACHIDE') // list joined by ';'
    expect(lines[1]).toContain('DIABETE_FAM')
  })

  it('de-identified FHIR: Patient(pseudonym) with no name and no birth date + one Condition per diagnosis', () => {
    const bundle = toDeidentifiedFhirBundle([
      row({
        pseudonym: 'PSN-9',
        diagnoses: [{ code: 'PREECLAMPSIE', icd10: 'U98.1' }, { code: 'PALUDISME' }],
      }),
    ])
    const patient = bundle.entry.find((e) => e.resource.resourceType === 'Patient')!.resource
    expect(patient.id).toBe('PSN-9')
    expect(patient.name).toBeUndefined()
    expect(patient.birthDate).toBeUndefined()
    const codings = bundle.entry
      .filter((e) => e.resource.resourceType === 'Condition')
      .map((e) => (e.resource.code as { coding: { code: string }[] }).coding.map((c) => c.code))
    expect(codings).toEqual([['PREECLAMPSIE', 'U98.1'], ['PALUDISME']])
  })

  it('de-identified FHIR: one AllergyIntolerance per allergen + one Observation per history item (local codes)', () => {
    const bundle = toDeidentifiedFhirBundle([
      row({ pseudonym: 'PSN-A', allergenCodes: ['PENICILLINE'], historyCodes: ['DIABETE_FAM'] }),
    ])
    const allergy = bundle.entry.find((e) => e.resource.resourceType === 'AllergyIntolerance')!.resource
    expect(JSON.stringify(allergy)).toContain('PENICILLINE')
    expect((allergy as { patient?: { reference?: string } }).patient?.reference).toBe('Patient/PSN-A')
    const obs = bundle.entry.find((e) => e.resource.resourceType === 'Observation')!.resource
    expect(JSON.stringify(obs)).toContain('DIABETE_FAM')
    expect(JSON.stringify(obs)).toContain('social-history')
  })

  it('de-identified FHIR: no dates and no narrative — codes ONLY (de-identification §5)', () => {
    const bundle = toDeidentifiedFhirBundle([
      row({ pseudonym: 'PSN-Z', allergenCodes: ['PENICILLINE'], historyCodes: ['ASTHME'] }),
    ])
    const s = JSON.stringify(bundle)
    // No date key may appear in the research bundle.
    expect(s).not.toMatch(/onset|recordedDate|effectiveDateTime|birthDate/i)
  })
})
