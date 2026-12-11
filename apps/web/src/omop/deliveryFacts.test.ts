import { describe, expect, it } from 'vitest'
import type { Delivery } from '@kenelafia/domain/entities'
import { deliveryEventDates, projectDeliveryFacts } from './deliveryFacts'

function delivery(over: Partial<Delivery> & Pick<Delivery, 'id' | 'status'>): Delivery {
  return {
    kind: 'Delivery',
    patientId: 'p1',
    siteId: 's',
    originDeviceId: 'd',
    version: 1,
    createdAt: '2026-04-01T02:00:00.000Z',
    createdBy: 'u',
    createdDevice: 'd',
    updatedAt: '2026-04-01T09:30:00.000Z',
    updatedBy: 'u',
    updatedDevice: 'd',
    updatedAtHlc: '1',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    fieldMeta: {},
    births: [],
    ...over,
  }
}

describe('projectDeliveryFacts', () => {
  it('projects a completed delivery with a namespaced mode code', () => {
    expect(
      projectDeliveryFacts([
        delivery({
          id: 'del-1',
          status: 'completed',
          deliveredAt: '2026-04-01T09:30:00.000Z',
          deliveryMode: 'VOIE_HAUTE',
          encounterId: 'enc-1',
          complications: ['Hémorragie'],
          notes: 'Mme Traoré',
          births: [
            {
              order: 1,
              outcome: 'live-birth',
              sex: 'female',
              birthWeightGrams: 3200,
            },
          ],
        }),
      ]),
    ).toEqual([
      {
        startDate: '2026-04-01',
        localCode: 'DELIVERY|VOIE_HAUTE',
        category: 'obstetric',
        encounterId: 'enc-1',
      },
    ])
  })

  it('falls back to bare DELIVERY when no mode was recorded', () => {
    expect(
      projectDeliveryFacts([
        delivery({
          id: 'del-2',
          status: 'completed',
          deliveredAt: '2026-04-02T12:00:00.000Z',
        }),
      ]),
    ).toEqual([
      {
        startDate: '2026-04-02',
        localCode: 'DELIVERY',
        category: 'obstetric',
        encounterId: undefined,
      },
    ])
  })

  it('excludes in-labor deliveries (not yet an occurrence)', () => {
    expect(
      projectDeliveryFacts([
        delivery({
          id: 'del-3',
          status: 'in-labor',
          laborOnsetAt: '2026-04-01T02:00:00.000Z',
        }),
      ]),
    ).toEqual([])
  })

  it('never exports free text or newborn vitals as source values', () => {
    const facts = projectDeliveryFacts([
      delivery({
        id: 'del-4',
        status: 'completed',
        deliveredAt: '2026-04-01T09:30:00.000Z',
        deliveryMode: 'VOIE_BASSE',
        notes: 'village de Démo',
        births: [{ order: 1, outcome: 'live-birth', birthWeightGrams: 2800 }],
      }),
    ])
    const blob = JSON.stringify(facts)
    expect(blob).not.toContain('Demo city')
    expect(blob).not.toContain('2800')
    expect(blob).not.toContain('birthWeight')
  })

  it('widens observation-period dates for completed deliveries only', () => {
    expect(
      deliveryEventDates([
        delivery({
          id: 'a',
          status: 'completed',
          deliveredAt: '2026-01-02T00:00:00.000Z',
        }),
        delivery({
          id: 'b',
          status: 'in-labor',
          laborOnsetAt: '2026-06-01T00:00:00.000Z',
        }),
      ]),
    ).toEqual(['2026-01-02'])
  })
})
