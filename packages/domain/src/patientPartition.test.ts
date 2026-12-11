import { describe, expect, it } from 'vitest'
import {
  mergePatientPayload,
  PATIENT_IDENTITY_FIELDS,
  projectPatientForAccess,
  splitPatientPayload,
} from './patientPartition'

const full = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'Patient',
  siteId: 'site',
  originDeviceId: 'dev',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u',
  createdDevice: 'dev',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u',
  updatedDevice: 'dev',
  updatedAtHlc: 'hlc',
  deletedAt: null,
  schemaVersion: 2,
  readableId: 'CSK-260001A',
  family: 'Doe',
  given: ['Jane'],
  gender: 'female',
  birthDate: '1990-01-01',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
  familyNormalized: 'doe',
  givenNormalized: 'jane',
  familyPhonetic: 'D',
  phone: '+221007700000',
  bloodGroup: 'O',
  rhesus: 'positive',
  allergiesSummary: 'penicillin',
  medicalHistorySummary: 'asthma',
  emergencyContactName: 'Awa',
  trustedPersonName: 'Ibrahim',
  advanceDirectivesSummary: 'Document held by sister',
  active: true,
  motherId: '22222222-2222-4222-8222-222222222222',
} as const

describe('patientPartition', () => {
  it('splits identity away from the clinical stub', () => {
    const { clinical, identity } = splitPatientPayload({ ...full })
    expect(identity.family).toBe('Doe')
    expect(identity.readableId).toBe('CSK-260001A')
    expect(identity.phone).toBe('+221007700000')
    expect(identity.trustedPersonName).toBe('Ibrahim')
    expect(identity.emergencyContactName).toBe('Awa')
    expect(clinical.family).toBeUndefined()
    expect(clinical.trustedPersonName).toBeUndefined()
    expect(clinical.bloodGroup).toBe('O')
    expect(clinical.allergiesSummary).toBe('penicillin')
    expect(clinical.advanceDirectivesSummary).toBe('Document held by sister')
    expect(clinical.motherId).toBe(full.motherId)
    expect(clinical.id).toBe(full.id)
    expect(clinical.kind).toBe('Patient')
  })

  it('round-trips through merge', () => {
    const { clinical, identity } = splitPatientPayload({ ...full })
    expect(mergePatientPayload(clinical, identity)).toEqual({ ...full })
  })

  it('leaves no identity field on the clinical half', () => {
    const { clinical } = splitPatientPayload({ ...full })
    for (const field of PATIENT_IDENTITY_FIELDS) expect(clinical[field]).toBeUndefined()
  })

  it('projects front-desk access without clinical summaries', () => {
    const desk = projectPatientForAccess({ ...full }, { identity: true, clinical: false })
    expect(desk.family).toBe('Doe')
    expect(desk.readableId).toBe('CSK-260001A')
    expect(desk.active).toBe(true)
    expect(desk.allergiesSummary).toBeUndefined()
    expect(desk.bloodGroup).toBeUndefined()
    expect(desk.motherId).toBeUndefined()
  })

  it('projects support access without identity', () => {
    const support = projectPatientForAccess({ ...full }, { identity: false, clinical: true })
    expect(support.family).toBeUndefined()
    expect(support.phone).toBeUndefined()
    expect(support.readableId).toBeUndefined()
    expect(support.bloodGroup).toBe('O')
    expect(support.allergiesSummary).toBe('penicillin')
    expect(support.motherId).toBe(full.motherId)
    expect(support.id).toBe(full.id)
  })

  it('drops enc on partial access so hydrate cannot restore stripped fields', () => {
    const sealed = {
      ...full,
      enc: { v: 1, iv: 'aa', ct: 'bb', alg: 'AES-GCM' },
    }
    const desk = projectPatientForAccess({ ...sealed }, { identity: true, clinical: false })
    const support = projectPatientForAccess({ ...sealed }, { identity: false, clinical: true })
    const fullAccess = projectPatientForAccess({ ...sealed }, { identity: true, clinical: true })
    expect(desk.enc).toBeUndefined()
    expect(desk.family).toBe('Doe')
    expect(support.enc).toBeUndefined()
    expect(support.bloodGroup).toBe('O')
    expect(fullAccess.enc).toEqual(sealed.enc)
  })
})
