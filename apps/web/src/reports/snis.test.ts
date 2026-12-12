import { describe, it, expect } from 'vitest'
import {
  buildSnisReport,
  dhis2FileName,
  dhis2Period,
  toDhis2DataValueSet,
  unmappedDhis2Elements,
  type SnisInput,
} from './snis'

function enc(patientId: string, typeText: string, date: string, finished = true) {
  return { patientId, typeText, date, finished }
}

const input: SnisInput = {
  siteName: 'CSCOM Test',
  periodStart: '2026-07-01',
  periodEnd: '2026-07-31',
  encounters: [
    enc('p1', 'CPN1', '2026-07-03'),
    enc('p1', 'CPN2', '2026-07-20'),
    enc('p2', 'CPN1', '2026-07-10'),
    enc('p3', 'CPN4', '2026-07-15'),
    enc('p4', 'CPN1', '2026-06-30'), // out of period
    enc('p5', 'CPN1', '2026-07-05', false), // not finalised
    enc('p6', 'Médecine générale', '2026-07-08'), // general activity
    enc('p7', 'Pédiatrie', '2026-07-12'), // general activity
  ],
  observations: [
    { patientId: 'p1', conceptCode: 'taux-hemoglobine', value: 9, date: '2026-07-03' }, // anaemia
    { patientId: 'p2', conceptCode: 'taux-hemoglobine', value: 12, date: '2026-07-10' },
    { patientId: 'p1', conceptCode: 'serologie-vih', value: 'NEGATIF', date: '2026-07-03' }, // screened
    { patientId: 'p3', conceptCode: 'reference-evacuation', value: true, date: '2026-07-15' }, // referred
    { patientId: 'p4', conceptCode: 'taux-hemoglobine', value: 8, date: '2026-06-30' }, // not seen → ignored
    // Seen this month, but measured, screened and referred during an earlier pregnancy → ignored
    { patientId: 'p2', conceptCode: 'taux-hemoglobine', value: 7, date: '2023-02-01' },
    { patientId: 'p2', conceptCode: 'serologie-vih', value: 'NEGATIF', date: '2023-02-01' },
    { patientId: 'p2', conceptCode: 'reference-evacuation', value: true, date: '2023-02-01' },
  ],
  diagnoses: [
    // Made-up codes from U90–U99 (assigned to no diagnosis), as an operator's coding pack sets them.
    { icd10: 'U99.0', date: '2026-07-08' },
    { icd10: 'U99.0', date: '2026-07-12' }, // 2nd case of the same code
    { icd10: 'U98.1', date: '2026-07-09' },
    { icd10: 'U99.0', date: '2026-06-28' }, // out of period → ignored
  ],
}

describe('aggregated SNIS report', () => {
  // APPROVED clinical content ⇒ ICD-10 morbidity is disclosed.
  const report = buildSnisReport(input, { discloseDiagnoses: true })
  const get = (k: string) => report.indicators.find((i) => i.key === k)?.value

  it('DHIS2 period in YYYYMM format', () => {
    expect(dhis2Period('2026-07-01')).toBe('202607')
    expect(report.period).toBe('202607')
  })

  it('general activity: total finalised consultations', () => {
    // Finalised within the period: p1×2 (CPN), p2, p3 (CPN), p6 (MG), p7 (péd.) = 6; p4 out of period, p5 not finalised.
    expect(get('consultations_total')).toBe(6)
  })

  it('counts CPN contacts by rank, within the period and finalised only', () => {
    expect(get('cpn_contacts')).toBe(4) // p1×2, p2, p3 (p4 out of period and p5 not finalised are excluded)
    expect(get('cpn1')).toBe(2) // p1, p2
    expect(get('cpn2')).toBe(1) // p1
    expect(get('cpn4')).toBe(1) // p3
  })

  it('ICD-10 morbidity: cases per code, within the period, sorted by descending frequency', () => {
    expect(report.morbidity).toEqual([
      { icd10: 'U99.0', count: 2 }, // 2 cases within the period (the 3rd is out of period)
      { icd10: 'U98.1', count: 1 },
    ])
    expect(report.diagnosisCasesWithheld).toBe(0)
  })

  it('de-duplicates the women seen', () => {
    expect(get('femmes_vues')).toBe(3) // p1, p2, p3
  })

  it('clinical indicators on the women seen (record-based approximation)', () => {
    expect(get('anemie')).toBe(1) // p1 (Hb 9); p4 is out of period and ignored
    expect(get('vih_depistees')).toBe(1) // p1
    expect(get('referees')).toBe(1) // p3
  })

  it('anaemia label carries the SIGNED pack bound (drift witness: re-signing updates this pin)', () => {
    // The literal 11 here is the pack's, not the report's: snis.ts derives it, and this
    // assertion is the witness that today's signed pack still says what the RMA row claims.
    expect(report.indicators.find((i) => i.key === 'anemie')?.label).toBe('Anémie (Hb < 11 g/dL)')
  })

  it('exports a DHIS2 dataValueSet with dataElement remapping (indicators + morbidity)', () => {
    const dvs = toDhis2DataValueSet(report, {
      orgUnit: 'ORGUNIT1',
      dataSet: 'DS1',
      elementMap: { cpn1: 'DE_CPN1', 'dx_U99.0': 'DE_PALU' },
    })
    expect(dvs.period).toBe('202607')
    expect(dvs.orgUnit).toBe('ORGUNIT1')
    expect(dvs.dataSet).toBe('DS1')
    expect(dvs.dataValues.find((d) => d.dataElement === 'DE_CPN1')?.value).toBe('2') // cpn1 remapped
    expect(dvs.dataValues.find((d) => d.dataElement === 'cpn_contacts')?.value).toBe('4') // raw key otherwise
    expect(dvs.dataValues.find((d) => d.dataElement === 'DE_PALU')?.value).toBe('2') // morbidity remapped
    expect(dvs.dataValues.find((d) => d.dataElement === 'dx_U98.1')?.value).toBe('1') // raw key otherwise
  })
})

describe('SNIS report — barrier 1.9 (candidate ICD-10 morbidity)', () => {
  it('UNAPPROVED content (the default): no ICD-10 morbidity disclosed, cases WITHHELD and traced', () => {
    const report = buildSnisReport(input) // discloseDiagnoses not supplied → safe default (withheld)
    expect(report.morbidity).toEqual([])
    expect(report.diagnosisCasesWithheld).toBe(3) // 3 cases within the period (the 4th is out of period)
    // …but the rest of the report (activity, CPN) stays intact.
    expect(report.indicators.find((i) => i.key === 'consultations_total')?.value).toBe(6)
    // …and no ICD-10 code leaks into the DHIS2 export.
    const dvs = toDhis2DataValueSet(report)
    expect(dvs.dataValues.some((d) => d.dataElement.startsWith('dx_'))).toBe(false)
    expect(report.morbidityNeedsCodingPack).toBe(false)
  })
})

describe('SNIS report — morbidity needs the operator’s coding pack', () => {
  it('without one, morbidity is empty and says why, withholding nothing', () => {
    const report = buildSnisReport(
      { ...input, diagnoses: [] },
      { discloseDiagnoses: true, diagnosisCodesSupplied: false },
    )
    expect(report.morbidityNeedsCodingPack).toBe(true)
    expect(report.morbidity).toEqual([])
    expect(report.diagnosisCasesWithheld).toBe(0)
    // The rest of the report stands.
    expect(report.indicators.find((i) => i.key === 'consultations_total')?.value).toBe(6)
  })

  it('with one, morbidity is counted as usual', () => {
    const report = buildSnisReport(input, { discloseDiagnoses: true, diagnosisCodesSupplied: true })
    expect(report.morbidityNeedsCodingPack).toBe(false)
    expect(report.morbidity).toHaveLength(2)
  })
})

/**
 * `cpn_total` is not a DHIS2 UID. Sent as a `dataElement`, an internal key is either rejected by the
 * receiving instance or — worse — mis-filed. The fallback stays, because no deployment has supplied
 * a map yet and refusing would leave no export at all; what changes is that it stops being silent.
 */
describe('DHIS2 export — an internal key must not pass for a mapped dataElement', () => {
  const report = buildSnisReport(input, { discloseDiagnoses: true })

  it('with no map, every indicator AND every morbidity row is reported unmapped', () => {
    const unmapped = unmappedDhis2Elements(report)
    // This is the state every export ships in today: the panel passes no map at all.
    expect(unmapped).toContain('cpn1')
    expect(unmapped).toContain('dx_U99.0')
    expect(unmapped).toHaveLength(report.indicators.length + report.morbidity.length)
  })

  it('a mapped key is not reported; only the rest is', () => {
    const unmapped = unmappedDhis2Elements(report, { cpn1: 'DE_CPN1', 'dx_U99.0': 'DE_PALU' })
    expect(unmapped).not.toContain('cpn1')
    expect(unmapped).not.toContain('dx_U99.0')
    expect(unmapped).toContain('cpn_contacts')
  })

  it('a fully mapped report reports nothing', () => {
    const full = Object.fromEntries(unmappedDhis2Elements(report).map((k, i) => [k, `DE_${i}`]))
    expect(unmappedDhis2Elements(report, full)).toEqual([])
  })

  it('the file name carries the admission, because the file outlives the screen', () => {
    expect(dhis2FileName(report)).toBe('snis-dhis2-202607-unmapped.json')
    const full = Object.fromEntries(unmappedDhis2Elements(report).map((k, i) => [k, `DE_${i}`]))
    expect(dhis2FileName(report, full)).toBe('snis-dhis2-202607.json')
  })

  it('the export still goes out — admitting the gap must not remove the feature', () => {
    const dvs = toDhis2DataValueSet(report)
    expect(dvs.dataValues.length).toBe(report.indicators.length + report.morbidity.length)
  })
})
