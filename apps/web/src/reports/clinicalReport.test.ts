import { describe, expect, it } from 'vitest'
import type { ClinicalReport } from '@kenelafia/domain/entities'
import { reportContentHash, verifyReportIntegrity } from './clinicalReport'

const CONTENT = {
  patientId: 'p1',
  encounterId: 'e1',
  authorId: 'u1',
  authorName: 'Dr Alpha',
  title: 'Compte-rendu de consultation',
  narrative: 'Patient stable, RAS.',
  contentSnapshot: '{"observations":[{"label":"Poids","value":"70 kg"}]}',
}

describe('reportContentHash', () => {
  it('is deterministic (stable, hex SHA-256)', async () => {
    const a = await reportContentHash(CONTENT)
    const b = await reportContentHash({ ...CONTENT })
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes when any signed field changes', async () => {
    const h = await reportContentHash(CONTENT)
    expect(await reportContentHash({ ...CONTENT, narrative: 'Patient instable.' })).not.toBe(h)
    expect(await reportContentHash({ ...CONTENT, title: 'Autre titre' })).not.toBe(h)
    expect(await reportContentHash({ ...CONTENT, contentSnapshot: '{}' })).not.toBe(h)
  })
})

describe('verifyReportIntegrity', () => {
  it('returns false for an unsigned report', async () => {
    const draft = { ...CONTENT, signature: undefined } as unknown as ClinicalReport
    expect(await verifyReportIntegrity(draft)).toBe(false)
  })

  it('is true while the stored content matches the sealed hash, false after tampering', async () => {
    const contentHash = await reportContentHash(CONTENT)
    const report = {
      ...CONTENT,
      status: 'final',
      signature: {
        signatoryId: 'u1',
        signatoryName: 'Dr Alpha',
        signatoryRole: 'Physician',
        signedAt: '2026-07-14T00:00:00.000Z',
        contentHash,
      },
    } as unknown as ClinicalReport

    expect(await verifyReportIntegrity(report)).toBe(true)

    const tampered = { ...report, narrative: 'Narratif altéré après signature.' } as ClinicalReport
    expect(await verifyReportIntegrity(tampered)).toBe(false)
  })
})
