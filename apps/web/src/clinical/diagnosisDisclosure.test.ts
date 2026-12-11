import { afterEach, describe, expect, it } from 'vitest'
import { mayDiscloseDiagnosisCodes } from './diagnosisDisclosure'
import {
  __resetContentTrustForTests,
  __setContentTrustForTests,
  type ContentTrustResult,
} from './contentTrust'

/** Disclosure gate: allowed only when clinical content pack is signed approved (trust from boot). */

function approvedTrust(): ContentTrustResult {
  return {
    state: 'verified-approved',
    status: {
      status: 'clinician-approved',
      approvedBy: 'Dr Test',
      country: 'ML',
      approvedAt: '2026-07-12',
      contentVersion: '0.2.0',
    },
    integrityFailure: false,
  }
}

afterEach(() => __resetContentTrustForTests())

describe('mayDiscloseDiagnosisCodes — disclosure barrier for coded diagnoses (1.9)', () => {
  it('explicit argument: follows the provided boolean (pure, testable without state)', () => {
    expect(mayDiscloseDiagnosisCodes(true)).toBe(true)
    expect(mayDiscloseDiagnosisCodes(false)).toBe(false)
  })

  it('safe default: UNVALIDATED content (draft) ⇒ disclosure DENIED', () => {
    __resetContentTrustForTests() // default state = draft
    expect(mayDiscloseDiagnosisCodes()).toBe(false)
  })

  it('content signed "approved" ⇒ disclosure ALLOWED', () => {
    __setContentTrustForTests(approvedTrust())
    expect(mayDiscloseDiagnosisCodes()).toBe(true)
  })

  it('integrity break (hash-mismatch) ⇒ falls back to draft ⇒ disclosure DENIED', () => {
    __setContentTrustForTests({
      state: 'hash-mismatch',
      status: { status: 'draft' },
      integrityFailure: true,
    })
    expect(mayDiscloseDiagnosisCodes()).toBe(false)
  })
})
