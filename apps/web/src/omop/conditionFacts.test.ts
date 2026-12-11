import { describe, expect, it } from 'vitest'
import type { Condition } from '@kenelafia/domain/entities'
import { conditionEventDates, projectConditionFacts } from './conditionFacts'

function problem(
  over: Partial<Condition> & Pick<Condition, 'id' | 'code' | 'clinicalStatus'>,
): Condition {
  return {
    kind: 'Condition',
    patientId: 'p1',
    recordedAt: '2026-04-01T10:00:00.000Z',
    label: 'Hypertension essentielle',
    siteId: 's',
    originDeviceId: 'd',
    version: 1,
    createdAt: '2026-04-01T10:00:00.000Z',
    createdBy: 'u',
    createdDevice: 'd',
    updatedAt: '2026-04-01T10:00:00.000Z',
    updatedBy: 'u',
    updatedDevice: 'd',
    updatedAtHlc: '1',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    fieldMeta: {},
    ...over,
  }
}

describe('projectConditionFacts', () => {
  // U99.0: a made-up code (U90–U99 are assigned to no diagnosis), as an operator's coding pack would set.
  it('projects a disclosed curated problem with ICD-10 and local code', () => {
    expect(
      projectConditionFacts(
        [
          problem({
            id: 'c1',
            code: 'HTA',
            clinicalStatus: 'active',
            icd10: 'U99.0',
            onsetDate: '2024-01-15',
            encounterId: 'enc-1',
          }),
        ],
        true,
      ),
    ).toEqual({
      conditions: [
        {
          startDate: '2024-01-15',
          icd10: 'U99.0',
          localCode: 'HTA',
          encounterId: 'enc-1',
        },
      ],
      withheld: 0,
    })
  })

  it('falls back to recordedAt when onset is absent', () => {
    const { conditions } = projectConditionFacts(
      [problem({ id: 'c2', code: 'HTA', clinicalStatus: 'active', icd10: 'U99.0' })],
      true,
    )
    expect(conditions[0].startDate).toBe('2026-04-01')
  })

  it('withholds ICD-10 when the disclosure barrier is down, counts it, and keeps the local code', () => {
    expect(
      projectConditionFacts(
        [problem({ id: 'c3', code: 'HTA', clinicalStatus: 'active', icd10: 'U99.0' })],
        false,
      ),
    ).toEqual({
      conditions: [{ startDate: '2026-04-01', localCode: 'HTA', encounterId: undefined }],
      withheld: 1,
    })
  })

  it('projects a problem with no ICD-10 code under its local code, withholding nothing', () => {
    for (const disclose of [true, false]) {
      expect(
        projectConditionFacts([problem({ id: 'a', code: 'HTA', clinicalStatus: 'active' })], disclose),
      ).toEqual({
        conditions: [{ startDate: '2026-04-01', localCode: 'HTA', encounterId: undefined }],
        withheld: 0,
      })
    }
  })

  it('skips refuted / entered-in-error rows', () => {
    expect(
      projectConditionFacts(
        [
          problem({
            id: 'b',
            code: 'HTA',
            clinicalStatus: 'active',
            icd10: 'U99.0',
            verificationStatus: 'refuted',
          }),
          problem({
            id: 'c',
            code: 'HTA',
            clinicalStatus: 'active',
            icd10: 'U99.0',
            verificationStatus: 'entered-in-error',
          }),
        ],
        true,
      ),
    ).toEqual({ conditions: [], withheld: 0 })
  })

  it('never puts the sealed label into the fact', () => {
    const { conditions } = projectConditionFacts(
      [
        problem({
          id: 'c4',
          code: 'HTA',
          clinicalStatus: 'active',
          icd10: 'U99.0',
          label: 'Mme Traoré — HTA village',
        }),
      ],
      true,
    )
    expect(JSON.stringify(conditions)).not.toContain('Traoré')
  })

  it('widens period dates with every exportable problem, coded or not', () => {
    const rows = [
      problem({ id: 'a', code: 'HTA', clinicalStatus: 'active', onsetDate: '2024-06-01' }),
      problem({ id: 'b', code: 'ASTHME', clinicalStatus: 'active', icd10: 'U99.0' }),
      problem({ id: 'c', code: 'HTA', clinicalStatus: 'active', verificationStatus: 'refuted' }),
    ]
    expect(conditionEventDates(rows)).toEqual(['2024-06-01', '2026-04-01'])
  })
})
