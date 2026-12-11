import { describe, expect, it } from 'vitest'
import {
  formatIcd10CmCode,
  parseCvxLine,
  parseHcpcsAnwebLine,
  parseIcd10CmOrderLine,
  parseIcd10PcsLine,
  parseNdcProductLine,
} from './openPacks.js'

describe('formatIcd10CmCode', () => {
  it('leaves chapter roots undotted and inserts a decimal after three characters', () => {
    expect(formatIcd10CmCode('ZZ0')).toBe('ZZ0')
    expect(formatIcd10CmCode('ZZ00')).toBe('ZZ0.0')
    expect(formatIcd10CmCode('zz001')).toBe('ZZ0.01')
  })
})

describe('parseIcd10CmOrderLine', () => {
  it('parses a billable code and a hierarchy header', () => {
    const billable = parseIcd10CmOrderLine(
      '00002 ZZ00    1 Sample condition, made-up billable entry                     Sample condition, made-up billable entry',
    )
    expect(billable).toMatchObject({
      concept_code: 'ZZ0.0',
      vocabulary_id: 'ICD10CM',
      concept_class_id: 'ICD10 code',
      domain_id: 'Condition',
    })
    expect(billable?.concept_name).toMatch(/Sample condition, made-up billable/i)

    const header = parseIcd10CmOrderLine(
      '00001 ZZ0     0 Sample condition group                                       Sample condition group',
    )
    expect(header).toMatchObject({
      concept_code: 'ZZ0',
      concept_class_id: 'ICD10 Hierarchy',
    })
  })

  it('refuses a truncated line', () => {
    expect(parseIcd10CmOrderLine('short')).toBeNull()
  })
})

describe('parseCvxLine', () => {
  it('parses an active and an inactive CVX row', () => {
    const active = parseCvxLine(
      '00        |Sample A|sample vaccine, made-up active entry||Active|False|2010/05/28',
    )
    expect(active).toMatchObject({
      concept_code: '00',
      vocabulary_id: 'CVX',
      domain_id: 'Drug',
      invalid_reason: null,
    })
    expect(active?.concept_name).toMatch(/made-up active entry/i)

    const inactive = parseCvxLine(
      '000       |Sample B|sample vaccine, made-up inactive entry||Inactive|False|2010/05/28',
    )
    expect(inactive?.invalid_reason).toBe('D')
  })

  it('skips the header and non-numeric codes', () => {
    expect(parseCvxLine('"CVX Code"|"Short"')).toBeNull()
    expect(parseCvxLine('xx|bad|bad||Active|False|2010/01/01')).toBeNull()
  })
})

describe('parseIcd10PcsLine', () => {
  it('parses a 7-character procedure code and its title', () => {
    const row = parseIcd10PcsLine('0000000 Sample procedure title, made-up entry')
    expect(row).toMatchObject({
      concept_code: '0000000',
      vocabulary_id: 'ICD10PCS',
      domain_id: 'Procedure',
      concept_class_id: 'ICD10PCS',
    })
    expect(row?.concept_name).toMatch(/Sample procedure title/i)
  })

  it('refuses a truncated line', () => {
    expect(parseIcd10PcsLine('00000')).toBeNull()
  })
})

describe('parseHcpcsAnwebLine', () => {
  it('parses a Level II procedure and skips CPT numeric and CDT dental codes', () => {
    const proc =
      'A0000001003Example transport service, per mile                                             Example transport           '
    const row = parseHcpcsAnwebLine(proc.padEnd(120, ' '))
    expect(row).toMatchObject({
      concept_code: 'A0000',
      vocabulary_id: 'HCPCS',
      concept_class_id: 'HCPCS',
      domain_id: 'Procedure',
    })
    expect(row?.concept_name).toMatch(/Example transport/i)

    const jDrug =
      'J0000001003Injection, exampline, up to 10 mg                                               Exampline injection         '
    expect(parseHcpcsAnwebLine(jDrug.padEnd(120, ' '))?.domain_id).toBe('Drug')

    const cpt =
      '00000001003Five-digit numeric row                                                          Numeric row                 '
    expect(parseHcpcsAnwebLine(cpt.padEnd(120, ' '))).toBeNull()

    const dental =
      'D0000001003Sample dental row, made-up                                                      Sample dental row           '
    expect(parseHcpcsAnwebLine(dental.padEnd(120, ' '))).toBeNull()
  })

  it('parses a Level II modifier record (RIC 7)', () => {
    const mod =
      '   ZZ001007Example modifier                                                                Example modifier            '
    const row = parseHcpcsAnwebLine(mod.padEnd(120, ' '))
    expect(row).toMatchObject({
      concept_code: 'ZZ',
      concept_class_id: 'HCPCS Modifier',
      vocabulary_id: 'HCPCS',
    })
  })
})

describe('parseNdcProductLine', () => {
  const header =
    'PRODUCTID\tPRODUCTNDC\tPRODUCTTYPENAME\tPROPRIETARYNAME\tPROPRIETARYNAMESUFFIX\tNONPROPRIETARYNAME\tDOSAGEFORMNAME\tROUTENAME\tSTARTMARKETINGDATE\tENDMARKETINGDATE\tMARKETINGCATEGORYNAME\tAPPLICATIONNUMBER\tLABELERNAME\tSUBSTANCENAME\tACTIVE_NUMERATOR_STRENGTH\tACTIVE_INGRED_UNIT\tPHARM_CLASSES\tDEASCHEDULE\tNDC_EXCLUDE_FLAG\tLISTING_RECORD_CERTIFIED_THROUGH'

  it('parses a dashed PRODUCTNDC with brand and ingredient', () => {
    const line =
      'id\t0000-0001\tHUMAN PRESCRIPTION DRUG\tExamplex\t\texampline\tINJECTION\tSUBCUTANEOUS\t20240328\t\tNDA\tNDA000000\tExample Labs\tEXAMPLINE\t2.5\tmg\t\t\tN\t20271231'
    const row = parseNdcProductLine(line, header.split('\t'))
    expect(row).toMatchObject({
      concept_code: '0000-0001',
      vocabulary_id: 'NDC',
      domain_id: 'Drug',
      invalid_reason: null,
    })
    expect(row?.concept_name).toMatch(/Examplex/i)
    expect(row?.concept_name).toMatch(/exampline/i)
  })

  it('marks excluded listings and skips the header', () => {
    const excluded =
      'id\t0000-0002\tHUMAN OTC DRUG\tGone\t\tolddrug\tTABLET\tORAL\t20000101\t20200101\tOTC\t\tX\tX\t\t\t\t\tE\t'
    expect(parseNdcProductLine(excluded, header.split('\t'))?.invalid_reason).toBe('D')
    expect(parseNdcProductLine(header)).toBeNull()
  })
})
