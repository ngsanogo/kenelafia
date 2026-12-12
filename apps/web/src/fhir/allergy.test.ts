import { describe, expect, it } from 'vitest'
import type { AllergyIntolerance } from '@kenelafia/domain/entities'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { allergyToFhir } from './allergy'

function allergy(over: Partial<AllergyIntolerance> = {}): AllergyIntolerance {
  return {
    id: 'alg-1',
    kind: 'AllergyIntolerance',
    siteId: 'site-1',
    originDeviceId: 'dev-1',
    version: 1,
    createdAt: '2026-07-14T00:00:00.000Z',
    createdBy: 'user-1',
    createdDevice: 'dev-1',
    updatedAt: '2026-07-14T00:00:00.000Z',
    updatedBy: 'user-1',
    updatedDevice: 'dev-1',
    updatedAtHlc: '1:1:dev-1',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    patientId: 'pat-1',
    allergenCode: 'PENICILLINE',
    allergenLabel: 'Pénicilline',
    category: 'medication',
    clinicalStatus: 'active',
    verificationStatus: 'confirmed',
    recordedAt: '2026-07-14T00:00:00.000Z',
    recordedBy: 'user-1',
    reaction: 'Urticaire',
    reactionSeverity: 'moderate',
    ...over,
  }
}

describe('allergyToFhir', () => {
  it('names no category when ours has no FHIR one', () => {
    expect(allergyToFhir(allergy({ category: 'food' })).category).toEqual(['food'])
    // `other` is not in the closed FHIR list: a receiver that validates would refuse the resource.
    expect(allergyToFhir(allergy({ category: 'other' }))).not.toHaveProperty('category')
  })

  it('maps to FHIR AllergyIntolerance with patient reference', () => {
    const out = allergyToFhir(allergy())
    expect(out.resourceType).toBe('AllergyIntolerance')
    expect(out.code).toEqual({
      coding: [{ system: CODE_SYSTEM.allergen, code: 'PENICILLINE', display: 'Pénicilline' }],
      text: 'Pénicilline',
    })
    expect(out.patient).toEqual({ reference: 'Patient/pat-1' })
    expect(out.reaction).toEqual([{ manifestation: [{ text: 'Urticaire' }], severity: 'moderate' }])
  })
})
