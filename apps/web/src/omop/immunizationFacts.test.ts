import { describe, expect, it } from 'vitest'
import type { Immunization } from '@kenelafia/domain/entities'
import { immunizationEventDates, projectImmunizationFacts } from './immunizationFacts'

function dose(
  over: Partial<Immunization> & Pick<Immunization, 'id' | 'status' | 'vaccineCode'>,
): Immunization {
  return {
    kind: 'Immunization',
    patientId: 'p1',
    administeredAt: '2026-03-15T10:00:00.000Z',
    label: 'Pentavalent',
    siteId: 's',
    originDeviceId: 'd',
    version: 1,
    createdAt: '2026-03-15T10:00:00.000Z',
    createdBy: 'u',
    createdDevice: 'd',
    updatedAt: '2026-03-15T10:00:00.000Z',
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

describe('projectImmunizationFacts', () => {
  it('projects a completed dose with lot and namespaced vaccine code', () => {
    const facts = projectImmunizationFacts([
      dose({
        id: 'imm-1',
        status: 'completed',
        vaccineCode: 'penta',
        lotNumber: 'LOT-42',
        doseNumber: 2,
        route: 'im',
        encounterId: 'enc-1',
      }),
    ])
    expect(facts).toEqual([
      {
        sourceId: 'imm-1',
        startDate: '2026-03-15',
        sourceCode: 'VACCINE|penta',
        quantity: 2,
        route: 'im',
        encounterId: 'enc-1',
        lotNumber: 'LOT-42',
      },
    ])
  })

  it('excludes not-done and entered-in-error (not exposures)', () => {
    expect(
      projectImmunizationFacts([
        dose({ id: 'a', status: 'not-done', vaccineCode: 'bcg' }),
        dose({ id: 'b', status: 'entered-in-error', vaccineCode: 'bcg' }),
      ]),
    ).toEqual([])
  })

  it('widens observation-period dates for completed doses only', () => {
    expect(
      immunizationEventDates([
        dose({
          id: 'a',
          status: 'completed',
          vaccineCode: 'bcg',
          administeredAt: '2026-01-02T00:00:00.000Z',
        }),
        dose({
          id: 'b',
          status: 'not-done',
          vaccineCode: 'bcg',
          administeredAt: '2026-06-01T00:00:00.000Z',
        }),
      ]),
    ).toEqual(['2026-01-02'])
  })

  it('projects a completed catalogue dose under its namespaced local code', () => {
    const facts = projectImmunizationFacts([
      dose({
        id: 'imm-bcg',
        status: 'completed',
        vaccineCode: 'VAC-BCG',
        lotNumber: 'LOT-1',
      }),
    ])
    expect(facts[0]?.sourceCode).toBe('VACCINE|VAC-BCG')
  })
})
