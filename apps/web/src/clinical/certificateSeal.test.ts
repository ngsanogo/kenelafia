import { describe, expect, it } from 'vitest'
import {
  certificateContentHash,
  signableCertificateContentOf,
  verifyCertificateIntegrity,
} from './certificateSeal'
import type { MedicalCertificate } from '@kenelafia/domain/entities'

function baseCert(over: Partial<MedicalCertificate> = {}): MedicalCertificate {
  return {
    id: 'c1',
    kind: 'MedicalCertificate',
    siteId: 'site-1',
    originDeviceId: 'device-1',
    version: 1,
    schemaVersion: 1,
    createdAt: '2026-07-21T10:00:00.000Z',
    createdBy: 'u1',
    createdDevice: 'device-1',
    updatedAt: '2026-07-21T10:00:00.000Z',
    updatedBy: 'u1',
    updatedDevice: 'device-1',
    updatedAtHlc: '1',
    del: 0,
    deletedAt: null,
    patientId: 'p1',
    templateId: 'sick-leave',
    authorId: 'u1',
    authorName: 'Dr Alpha',
    status: 'issued',
    fields: {
      templateId: 'sick-leave',
      startDate: '2026-07-21',
      endDate: '2026-07-25',
    },
    readableId: 'C-26-0001',
    signature: {
      signatoryId: 'u1',
      signatoryName: 'Dr Alpha',
      signatoryRole: 'Physician',
      signedAt: '2026-07-21T10:00:00.000Z',
      contentHash: 'pending',
    },
    issuedAt: '2026-07-21T10:00:00.000Z',
    ...over,
  }
}

describe('certificateSeal', () => {
  it('produces a stable hash for the same signable content', async () => {
    const a = signableCertificateContentOf(baseCert())
    const b = signableCertificateContentOf(baseCert())
    expect(await certificateContentHash(a)).toBe(await certificateContentHash(b))
  })

  it('detects tampering after issue', async () => {
    const content = signableCertificateContentOf(baseCert())
    const hash = await certificateContentHash(content)
    const sealed = baseCert({
      signature: {
        signatoryId: 'u1',
        signatoryName: 'Dr Alpha',
        signatoryRole: 'Physician',
        signedAt: '2026-07-21T10:00:00.000Z',
        contentHash: hash,
      },
    })
    expect(await verifyCertificateIntegrity(sealed)).toBe(true)

    const tampered: MedicalCertificate = {
      ...sealed,
      fields: {
        templateId: 'sick-leave',
        startDate: '2026-07-21',
        endDate: '2026-08-01',
      },
    }
    expect(await verifyCertificateIntegrity(tampered)).toBe(false)
  })

  it('detects a tampered signatory after issue (the seal binds who signed, not only content)', async () => {
    const hash = await certificateContentHash(signableCertificateContentOf(baseCert()))
    const sealed = baseCert({
      signature: {
        signatoryId: 'u1',
        signatoryName: 'Dr Alpha',
        signatoryRole: 'Physician',
        signedAt: '2026-07-21T10:00:00.000Z',
        contentHash: hash,
      },
    })
    expect(await verifyCertificateIntegrity(sealed)).toBe(true)

    // Rewriting who signed (or their role, or backdating the signature) must break integrity — a legal
    // certificate printed under an "integrity verified" banner cannot carry a forged signatory.
    const forgedSignatory: MedicalCertificate = {
      ...sealed,
      signature: { ...sealed.signature!, signatoryName: 'Dr Impostor' },
    }
    expect(await verifyCertificateIntegrity(forgedSignatory)).toBe(false)

    const forgedRole: MedicalCertificate = {
      ...sealed,
      signature: { ...sealed.signature!, signatoryRole: 'ItAdmin' },
    }
    expect(await verifyCertificateIntegrity(forgedRole)).toBe(false)
  })
})
