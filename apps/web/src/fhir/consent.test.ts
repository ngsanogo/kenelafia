import { describe, expect, it } from 'vitest'
import type { Consent } from '@kenelafia/domain/entities'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { consentToFhir } from './resources'

const meta = {
  siteId: 'site-1',
  originDeviceId: 'device-1',
  version: 1,
  createdAt: '2026-08-13T10:00:00.000Z',
  createdBy: 'user-1',
  createdDevice: 'device-1',
  updatedAt: '2026-08-13T10:00:00.000Z',
  updatedBy: 'user-1',
  updatedDevice: 'device-1',
  updatedAtHlc: '000000000000000:00000:device-1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function consent(over: Partial<Consent> = {}): Consent {
  return {
    ...meta,
    id: 'c-1',
    kind: 'Consent',
    patientId: 'pat-1',
    purpose: 'research',
    decision: 'permit',
    effectiveDate: '2026-08-13T09:00:00.000Z',
    ...over,
  }
}

describe('consentToFhir', () => {
  it('projects the profile mandatory set with provision.type = decision', () => {
    const res = consentToFhir(consent())
    expect(res).toMatchObject({
      resourceType: 'Consent',
      id: 'c-1',
      status: 'active',
      patient: { reference: 'Patient/pat-1' },
      dateTime: '2026-08-13T09:00:00.000Z',
      provision: { type: 'permit', period: { start: '2026-08-13T09:00:00.000Z' } },
    })
    expect(res.scope).toEqual({
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/consentscope',
          code: 'research',
        },
      ],
    })
    expect(res.category).toEqual([
      {
        coding: [
          {
            system: CODE_SYSTEM.consentPurpose,
            code: 'research',
            display: 'Recherche',
          },
        ],
      },
    ])
  })

  it('maps care → treatment scope and deny → provision.type deny (refusal stays active)', () => {
    const res = consentToFhir(consent({ purpose: 'care', decision: 'deny' }))
    expect(res.status).toBe('active')
    expect(res.provision).toMatchObject({ type: 'deny' })
    expect((res.scope as { coding: { code: string }[] }).coding[0].code).toBe('treatment')
  })

  it('maps quality and data-sharing onto patient-privacy scope (HL7 has no finer code)', () => {
    expect(
      (consentToFhir(consent({ purpose: 'quality' })).scope as { coding: { code: string }[] }).coding[0]
        .code,
    ).toBe('patient-privacy')
    expect(
      (
        consentToFhir(consent({ purpose: 'data-sharing' })).scope as {
          coding: { code: string }[]
        }
      ).coding[0].code,
    ).toBe('patient-privacy')
  })

  it('chains supersedes via sourceReference and carries studyId as identifier', () => {
    const res = consentToFhir(
      consent({
        id: 'c-2',
        supersedes: 'c-1',
        studyId: 'ETUDE-X',
        decision: 'deny',
      }),
    )
    expect(res.sourceReference).toEqual({ reference: 'Consent/c-1' })
    expect(res.identifier).toEqual([{ system: `${CODE_SYSTEM.local}/research-study`, value: 'ETUDE-X' }])
    expect(res.provision).toMatchObject({ type: 'deny' })
  })

  it('marks soft-deleted consents entered-in-error without inventing a note element', () => {
    const res = consentToFhir(consent({ deletedAt: '2026-08-14T00:00:00.000Z', note: 'revoked orally' }))
    expect(res.status).toBe('entered-in-error')
    expect(res).not.toHaveProperty('note')
  })
})
