// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { __resetContentTrustForTests, __setContentTrustForTests } from '@/clinical/contentTrust'
import { ClinicalContentPanel } from './ClinicalContentPanel'

afterEach(() => {
  cleanup()
  __resetContentTrustForTests()
})

/** Offline panel of the running pack version in draft / approved / integrity-failure states. */
describe('ClinicalContentPanel', () => {
  it('shows the draft pack with its version', () => {
    __setContentTrustForTests({
      state: 'verified-draft',
      status: { status: 'draft' },
      integrityFailure: false,
      keyId: '986e783adeadbeef',
      contentVersion: '0.2.0-draft',
    })
    render(<ClinicalContentPanel />)

    expect(screen.getByText(S.clinicalContent.draft)).toBeInTheDocument()
    expect(
      screen.getByText(S.clinicalContent.versionLine('0.2.0-draft', '986e783a')),
    ).toBeInTheDocument()
    expect(screen.getByText(S.clinicalContent.draftHint)).toBeInTheDocument()
  })

  it('names the approving clinician once the pack is approved', () => {
    __setContentTrustForTests({
      state: 'verified-approved',
      status: {
        status: 'clinician-approved',
        approvedBy: 'Dr Awa Diarra',
        country: 'ML',
        approvedAt: '2026-08-01T00:00:00.000Z',
        contentVersion: '1.0.0',
      },
      integrityFailure: false,
      keyId: 'aabbccdd00112233',
      contentVersion: '1.0.0',
    })
    render(<ClinicalContentPanel />)

    expect(screen.getByText(S.clinicalContent.approved)).toBeInTheDocument()
    expect(screen.getByText(S.clinicalContent.approvedBy('Dr Awa Diarra', 'ML'))).toBeInTheDocument()
  })

  it('flags a tampered pack as an integrity failure, not as a mere draft', () => {
    __setContentTrustForTests({
      state: 'hash-mismatch',
      status: { status: 'draft' },
      integrityFailure: true,
      keyId: '986e783adeadbeef',
      contentVersion: '0.2.0-draft',
    })
    render(<ClinicalContentPanel />)

    expect(screen.getByText(S.clinicalContent.integrityFailure)).toBeInTheDocument()
    expect(screen.queryByText(S.clinicalContent.draft)).not.toBeInTheDocument()
    expect(screen.getByText(S.clinicalContent.integrityHint)).toBeInTheDocument()
  })
})
