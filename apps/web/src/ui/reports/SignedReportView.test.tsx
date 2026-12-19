// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ClinicalReport } from '@kenelafia/domain/entities'
import { reportContentHash, signableContentOf } from '@/reports/clinicalReport'
import { SignedReportView } from './SignedReportView'

/**
 * The « Signé » badge must not attest without verifying: a report whose content no longer matches
 * its digest must not show the same green shield as an intact one.
 *
 * What this test does not prove, and must not be made to say: the seal is an unkeyed SHA-256
 * (`entities.ts` says so). It proves non-alteration, never the identity of the signatory — this is
 * not a qualified signature.
 */

afterEach(cleanup)

const BASE = {
  id: 'r1',
  kind: 'ClinicalReport',
  patientId: 'p1',
  encounterId: 'e1',
  status: 'final',
  narrative: 'Consultation prénatale sans particularité.',
  signature: {
    signatoryId: 'u1',
    signatoryName: 'Dr Diarra',
    signedAt: '2026-06-01T10:00:00.000Z',
    contentHash: '',
  },
} as unknown as ClinicalReport

async function sealed(): Promise<ClinicalReport> {
  const hash = await reportContentHash(signableContentOf(BASE))
  return { ...BASE, signature: { ...BASE.signature, contentHash: hash } } as ClinicalReport
}

function view(report: ClinicalReport) {
  render(
    <SignedReportView
      report={report}
      busy={false}
      canWrite={false}
      canCoSign={false}
      currentUserId="u2"
      onPrint={vi.fn()}
      onCoSign={vi.fn()}
      onAmend={vi.fn()}
    />,
  )
}

describe('SignedReportView - the badge tells the truth', () => {
  it('attests when the digest matches', async () => {
    view(await sealed())
    // EXACT text: the « Signé le … par … » line also appears in the view, and a loose `/Signé/`
    // would match it even if the badge had gone.
    await waitFor(() => expect(screen.getByText('Signé')).toBeInTheDocument())
    expect(screen.queryByText(/Modifié après la signature/)).not.toBeInTheDocument()
  })

  it('WARNS when the content changed after signing', async () => {
    const intact = await sealed()
    // The narrative is modified AFTER the fact: the recorded digest no longer matches.
    const tampered = { ...intact, narrative: 'Texte remplacé après signature.' } as ClinicalReport

    view(tampered)
    await waitFor(() => expect(screen.getByText(/Modifié après la signature/)).toBeInTheDocument())
    // And above all: the green shield does not coexist with the alert.
    expect(screen.queryByText('Signé')).not.toBeInTheDocument()
  })

  it('FAIL-CLOSED: an unsigned report attests to nothing', async () => {
    const unsigned = { ...BASE, signature: undefined } as unknown as ClinicalReport
    view(unsigned)
    await waitFor(() => expect(screen.getByText(/Modifié après la signature/)).toBeInTheDocument())
  })
})
