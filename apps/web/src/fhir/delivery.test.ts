import { describe, expect, it } from 'vitest'
import { deliveryToFhir } from './resources'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { Delivery } from '@kenelafia/domain/entities'

// Completed delivery fixture: both `laborOnsetAt` and `deliveredAt` are set.
const completed: Delivery = {
  id: 'del-1',
  kind: 'Delivery',
  siteId: 'site-1',
  originDeviceId: 'dev-1',
  version: 2,
  createdAt: '2026-07-20T02:00:00.000Z',
  createdBy: 'user-1',
  createdDevice: 'dev-1',
  updatedAt: '2026-07-20T09:30:00.000Z',
  updatedBy: 'user-1',
  updatedDevice: 'dev-1',
  updatedAtHlc: '2',
  deletedAt: null,
  del: 0,
  schemaVersion: 1,
  patientId: 'mother-1',
  pregnancyId: 'preg-1',
  encounterId: 'enc-1',
  status: 'completed',
  laborOnsetAt: '2026-07-20T02:00:00.000Z',
  deliveredAt: '2026-07-20T09:30:00.000Z',
  deliveryMode: 'VOIE_HAUTE',
  attendantId: 'midwife-1',
  complications: ['Hémorragie de la délivrance', 'U98.2'],
  notes: 'Délivrance dirigée, révision utérine.',
  births: [{ order: 1, outcome: 'live-birth', sex: 'female', birthWeightGrams: 3200 }],
}

describe('deliveryToFhir', () => {
  it('emits a Procedure for the delivery act against the MOTHER, coded by delivery mode', () => {
    const r = deliveryToFhir(completed)
    expect(r.resourceType).toBe('Procedure')
    expect(r.id).toBe('del-1')
    expect(r.status).toBe('completed')
    // Mode under our value-set CodeSystem — never a guessed ICHI/procedure code.
    expect(r.code).toMatchObject({
      coding: [{ system: CODE_SYSTEM.valueSet, code: 'VOIE_HAUTE', display: 'Césarienne' }],
      text: 'Césarienne',
    })
    expect(r.category).toMatchObject({
      coding: [{ system: CODE_SYSTEM.procedureCategory, code: 'obstetric' }],
    })
    expect(r.subject).toMatchObject({ reference: 'Patient/mother-1' })
    expect(r.performer).toEqual([{ actor: { reference: 'Practitioner/midwife-1' } }])
    expect(r.encounter).toMatchObject({ reference: 'Encounter/enc-1' })
  })

  it('carries the labour DURATION as a performedPeriod (onset → birth), never a lossy instant', () => {
    const r = deliveryToFhir(completed)
    expect(r.performedPeriod).toEqual({
      start: '2026-07-20T02:00:00.000Z',
      end: '2026-07-20T09:30:00.000Z',
    })
    expect(r.performedDateTime).toBeUndefined()
  })

  it('projects complications and notes faithfully as free text (no asserted classification, §7)', () => {
    const r = deliveryToFhir(completed)
    // Free-text and ICD-looking strings both project as text — no coding we do not hold (§7).
    expect(r.complication).toEqual([{ text: 'Hémorragie de la délivrance' }, { text: 'U98.2' }])
    expect(r.note).toEqual([{ text: 'Délivrance dirigée, révision utérine.' }])
  })

  it('an ongoing labour is in-progress, has only an open-ended start, and no coded mode yet', () => {
    const inLabor: Delivery = {
      ...completed,
      id: 'del-2',
      status: 'in-labor',
      deliveredAt: undefined,
      deliveryMode: undefined,
      complications: undefined,
      notes: undefined,
      births: undefined,
    }
    const r = deliveryToFhir(inLabor)
    expect(r.status).toBe('in-progress')
    // No mode → generic text, never an invented code.
    expect(r.code).toEqual({ text: 'Accouchement' })
    expect(r.performedPeriod).toEqual({ start: '2026-07-20T02:00:00.000Z' })
    expect(r.performedDateTime).toBeUndefined()
    expect(r.complication).toBeUndefined()
    expect(r.note).toBeUndefined()
  })

  it('a birth with no recorded labour onset falls back to the instant (performedDateTime)', () => {
    const noOnset: Delivery = { ...completed, id: 'del-3', laborOnsetAt: undefined }
    const r = deliveryToFhir(noOnset)
    expect(r.performedDateTime).toBe('2026-07-20T09:30:00.000Z')
    expect(r.performedPeriod).toBeUndefined()
  })

  it('an UNRESOLVABLE mode code yields the coding but NO display — never a fabricated label', () => {
    const oddMode: Delivery = { ...completed, id: 'del-4', deliveryMode: 'MODE_INCONNU_XYZ' }
    const r = deliveryToFhir(oddMode)
    const code = r.code as { coding: { code?: string; display?: string }[]; text?: string }
    expect(code.coding[0].code).toBe('MODE_INCONNU_XYZ')
    expect(code.coding[0].display).toBeUndefined()
    expect(code.text).toBeUndefined()
  })
})
