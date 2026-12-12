import { describe, expect, it } from 'vitest'
import {
  patientAccessForRole,
  patientAccessIsFull,
  projectPatientPatchForAccess,
} from './identityVault.js'
import { encryptPayload, decryptPayload, singleKeyring } from './payloadCrypto.js'
import { splitPatientPayload, mergePatientPayload } from '@kenelafia/domain/patientPartition'

describe('identityVault helpers', () => {
  it('maps roles to identity vs clinical access', () => {
    expect(patientAccessForRole('MedicalSecretary')).toEqual({ identity: true, clinical: false })
    expect(patientAccessForRole('TechnicalSupport')).toEqual({ identity: false, clinical: true })
    expect(patientAccessForRole('Physician')).toEqual({ identity: true, clinical: true })
    expect(patientAccessForRole('DataEngineer')).toEqual({ identity: true, clinical: true })
    expect(patientAccessForRole(null)).toEqual({ identity: false, clinical: false })
    expect(patientAccessIsFull(patientAccessForRole('Physician'))).toBe(true)
    expect(patientAccessIsFull(patientAccessForRole('MedicalSecretary'))).toBe(false)
    // A physician kept on the clinical stub must not still receive identity.
    expect(patientAccessForRole('Physician', { grant: [], revoke: ['patient:read'] })).toEqual({
      identity: false,
      clinical: true,
    })
    expect(
      patientAccessIsFull(patientAccessForRole('Physician', { grant: [], revoke: ['patient:read'] })),
    ).toBe(false)
  })

  it('scrubs enc and withheld fields from a partial-access push patch', () => {
    const patch = {
      phone: '+221007700000',
      allergiesSummary: 'should-drop',
      enc: { v: 1, iv: 'x', ct: 'y', alg: 'AES-GCM' },
      updatedAtHlc: 'hlc',
    }
    const desk = projectPatientPatchForAccess(patch, patientAccessForRole('MedicalSecretary'))
    expect(desk.phone).toBe('+221007700000')
    expect(desk.allergiesSummary).toBeUndefined()
    expect(desk.enc).toBeUndefined()
    expect(desk.updatedAtHlc).toBe('hlc')
    const full = projectPatientPatchForAccess(patch, patientAccessForRole('Physician'))
    expect(full.enc).toEqual(patch.enc)
    expect(full.allergiesSummary).toBe('should-drop')
  })

  it('encrypts identity under a distinct vault purpose from clinical', () => {
    const clinicalRing = singleKeyring('clinical-secret-32-characters-long!!')
    const identityRing = singleKeyring('identity-secret-32-characters-long!!')
    const siteId = 'site-a'
    const { clinical, identity } = splitPatientPayload({
      id: 'p1',
      kind: 'Patient',
      family: 'Doe',
      bloodGroup: 'O',
    })
    const sealedClinical = encryptPayload(clinicalRing, siteId, clinical, 'clinical')
    const sealedIdentity = encryptPayload(identityRing, siteId, identity, 'identity')
    expect(decryptPayload(clinicalRing, siteId, sealedClinical, 'clinical').bloodGroup).toBe('O')
    expect(decryptPayload(identityRing, siteId, sealedIdentity, 'identity').family).toBe('Doe')
    // Wrong vault purpose must not silently succeed with the other keyring's envelope.
    expect(() => decryptPayload(clinicalRing, siteId, sealedIdentity, 'clinical')).toThrow(
      /not encrypted|Unsupported state|bad decrypt|unable to authenticate/i,
    )
    expect(mergePatientPayload(clinical, identity).family).toBe('Doe')
  })
})
