import { describe, expect, it } from 'vitest'
import type { Delivery, Encounter, Observation, ObservationValue } from '@kenelafia/domain/entities'
import { conceptToCodeable } from '@/clinical/registry'
import {
  exportableClinicalObservationsForResearch,
  exportableEncountersForResearch,
  historyValueCodes,
} from './researchData'

const meta = {
  siteId: 'site-1',
  originDeviceId: 'd1',
  version: 1,
  createdAt: '2026-06-01T10:00:00Z',
  createdBy: 'u',
  createdDevice: 'd1',
  updatedAt: '2026-06-01T10:00:00Z',
  updatedBy: 'u',
  updatedDevice: 'd1',
  updatedAtHlc: '000000001700000:00001:d1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function obs(
  conceptCode: string,
  value: ObservationValue,
  over: Partial<Observation> = {},
): Observation {
  return {
    ...meta,
    id: `o-${conceptCode}-${JSON.stringify(value)}`,
    kind: 'Observation',
    patientId: 'p1',
    encounterId: 'enc-1',
    code: conceptToCodeable(conceptCode),
    conceptCode,
    valueType: 'code',
    value,
    status: 'final',
    effectiveDateTime: '2026-06-01',
    ...over,
  }
}

const deliveryMeta = {
  siteId: 'site-1',
  originDeviceId: 'd1',
  version: 1,
  createdAt: '2026-06-01T10:00:00Z',
  createdBy: 'u',
  createdDevice: 'd1',
  updatedAt: '2026-06-01T10:00:00Z',
  updatedBy: 'u',
  updatedDevice: 'd1',
  updatedAtHlc: '000000001700000:00001:d1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function encounter(id: string): Encounter {
  return {
    ...meta,
    id,
    kind: 'Encounter',
    patientId: 'p1',
    status: 'in-progress',
    periodStart: '2026-06-01T08:00:00Z',
    type: { coding: [{ code: 'LABOR', display: 'Travail' }] },
  } as Encounter
}

function inLaborDelivery(encounterId: string): Delivery {
  return {
    ...deliveryMeta,
    id: 'del-1',
    kind: 'Delivery',
    patientId: 'p1',
    status: 'in-labor',
    encounterId,
    laborOnsetAt: '2026-06-01T08:00:00Z',
  }
}

describe('research export boundary — open labour', () => {
  it('drops LABOR encounters and partogram observations while delivery is in-labor', () => {
    const enc = encounter('enc-labor')
    const deliveries = [inLaborDelivery('enc-labor')]
    expect(exportableEncountersForResearch([enc], deliveries)).toEqual([])
    const partogram = obs('dilatation-cervicale', 4, { encounterId: 'enc-labor', id: 'o-dil' })
    const vitals = obs('poids', 62, {
      conceptCode: 'poids',
      encounterId: 'enc-other',
      valueType: 'quantity',
    })
    const exportable = exportableClinicalObservationsForResearch([partogram, vitals], deliveries)
    expect(exportable.map((o) => o.id)).toEqual([vitals.id])
  })

  it('keeps the same encounter and observations after the birth is recorded', () => {
    const enc = encounter('enc-labor')
    const completed: Delivery = {
      ...inLaborDelivery('enc-labor'),
      status: 'completed',
      deliveredAt: '2026-06-01T12:00:00Z',
    }
    expect(exportableEncountersForResearch([enc], [completed]).map((e) => e.id)).toEqual(['enc-labor'])
    const partogram = obs('dilatation-cervicale', 4, { encounterId: 'enc-labor', id: 'o-dil' })
    expect(exportableClinicalObservationsForResearch([partogram], [completed]).map((o) => o.id)).toEqual(
      ['o-dil'],
    )
  })
})

describe('historyValueCodes — projecting coded history for the cohort', () => {
  it('collects the codes of isHistory concepts (multi-select and single), deduplicated', () => {
    const codes = historyValueCodes([
      obs('atcd-familiaux-codes', ['DIABETE_FAM', 'HTA_FAM']),
      obs('atcd-medicaux-codes', ['DIABETE_FAM']), // cross-encounter duplicate → deduplicated
      obs('atcd-chirurgicaux-codes', 'CESARIENNE_ANT'), // single value
    ])
    expect([...codes].sort()).toEqual(['CESARIENNE_ANT', 'DIABETE_FAM', 'HTA_FAM'])
  })

  it('ignores concepts that are NOT isHistory (e.g. diagnosis, measurement)', () => {
    const codes = historyValueCodes([
      obs('diagnostic-obstetrical', 'PREECLAMPSIE'),
      obs('poids', 62, { valueType: 'quantity' }),
    ])
    expect(codes).toEqual([])
  })

  it('excludes entered-in-error observations', () => {
    const codes = historyValueCodes([
      obs('atcd-familiaux-codes', ['DIABETE_FAM'], { status: 'entered-in-error' }),
    ])
    expect(codes).toEqual([])
  })
})
