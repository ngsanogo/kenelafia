import { describe, expect, it } from 'vitest'
import { reportSignatureLines, reportSnapshotFrom, signedReportPrintData } from './signedReportView'
import type { ClinicalReport } from '@kenelafia/domain/entities'
import type { ConsultationReportData, ReportLetter } from './consultationReport'

// Minimal cast: only signature / coSignature / coSignedBy are read.
const author = {
  signatoryId: 'author',
  signatoryName: 'Dr Author',
  signatoryRole: 'Physician' as const,
  signedAt: '2026-01-01T00:00:00.000Z',
  contentHash: 'h',
}
const co = {
  signatoryId: 'senior',
  signatoryName: 'Dr Sénior',
  signatoryRole: 'Physician' as const,
  signedAt: '2026-01-02T00:00:00.000Z',
  contentHash: 'h',
}

function report(over: Partial<ClinicalReport>): ClinicalReport {
  return { kind: 'ClinicalReport', signature: author, ...over } as unknown as ClinicalReport
}

describe('reportSignatureLines — a co-signature renders only when server-policed (#audit)', () => {
  it('gives each signatory their own professional number', () => {
    const lines = reportSignatureLines(
      report({ coSignature: co, coSignedBy: 'senior' }),
      new Map([['senior', 'M-77']]),
    )
    expect(lines.map((l) => l.number)).toEqual([undefined, 'M-77'])
  })

  it('renders a co-signature backed by the clear coSignedBy marker', () => {
    const lines = reportSignatureLines(report({ coSignature: co, coSignedBy: 'senior' }))
    expect(lines.some((l) => l.name === 'Dr Sénior')).toBe(true)
  })

  it('does NOT render a forged co-signature with no / a mismatched clear marker', () => {
    expect(reportSignatureLines(report({ coSignature: co })).some((l) => l.name === 'Dr Sénior')).toBe(
      false,
    )
    expect(
      reportSignatureLines(report({ coSignature: co, coSignedBy: 'someone-else' })).some(
        (l) => l.name === 'Dr Sénior',
      ),
    ).toBe(false)
    expect(reportSignatureLines(report({ coSignature: co })).some((l) => l.name === 'Dr Author')).toBe(
      true,
    )
  })
})

describe('the frozen snapshot of a letter', () => {
  const data: ConsultationReportData = {
    title: 'Lettre de référence',
    identity: [{ label: 'Nom', value: 'Patient Test' }],
    encounter: [],
    observations: [],
    practitionerName: 'Dr Author',
    generatedAt: '2026-12-11',
    contentApproved: false,
  }
  const letter: ReportLetter = {
    purpose: 'referral',
    recipient: 'Hôpital de district A',
    allergies: ['Pénicillines — Urticaire'],
    treatments: ['Amlodipine 5 mg — 1 cp le matin'],
    problems: [],
  }

  /** Every report signed so far was hashed over this exact text: a letter must not change it. */
  it('leaves a report’s snapshot byte for byte what it was', () => {
    expect(reportSnapshotFrom(data)).toBe(
      '{"contentApproved":false,"encounter":[],"identity":[{"label":"Nom","value":"Patient Test"}],"observations":[]}',
    )
  })

  it('prints a letter from what was frozen, and ignores a block that is not one', async () => {
    const frozen = report({
      narrative: 'Motif.',
      finalizedAt: '2026-12-11T10:00:00.000Z',
      contentSnapshot: reportSnapshotFrom({ ...data, letter }),
    })
    expect((await signedReportPrintData(frozen)).letter).toEqual(letter)

    const odd = JSON.stringify({ ...JSON.parse(reportSnapshotFrom(data)), letter: { purpose: 'other' } })
    expect(
      (
        await signedReportPrintData(
          report({ narrative: 'Motif.', finalizedAt: '2026-12-11T10:00:00.000Z', contentSnapshot: odd }),
        )
      ).letter,
    ).toBe(undefined)
  })
})
