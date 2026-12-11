import { describe, expect, it } from 'vitest'
import { IMAGING_MODALITIES, isImagingReported, isImagingActive, isAwaitingReport } from './imaging'
import type { ReportSignature } from './entities'

const SIG: ReportSignature = {
  signatoryId: 'u1',
  signatoryName: 'Dr X',
  signatoryRole: 'Physician',
  signedAt: '2026-06-01T00:00:00.000Z',
  contentHash: 'a'.repeat(64),
}

describe('imaging domain helpers', () => {
  it('lists the offered modalities in a stable order', () => {
    expect(IMAGING_MODALITIES).toEqual([
      'radiography',
      'ultrasound',
      'ct-scan',
      'mri',
      'mammography',
      'other',
    ])
  })

  it('isImagingReported is fail-closed: reported status AND a signature, both required', () => {
    expect(isImagingReported({ status: 'reported', reportSignature: SIG })).toBe(true)
    // A "reported" status with no signature is not a report (defends against a half-written row).
    expect(isImagingReported({ status: 'reported', reportSignature: undefined })).toBe(false)
    expect(isImagingReported({ status: 'acquired', reportSignature: SIG })).toBe(false)
  })

  it('isAwaitingReport covers requested and acquired, not reported or cancelled', () => {
    expect(isAwaitingReport({ status: 'requested' })).toBe(true)
    expect(isAwaitingReport({ status: 'acquired' })).toBe(true)
    expect(isAwaitingReport({ status: 'reported' })).toBe(false)
    expect(isAwaitingReport({ status: 'cancelled' })).toBe(false)
  })

  it('isImagingActive excludes only cancelled orders', () => {
    expect(isImagingActive({ status: 'requested' })).toBe(true)
    expect(isImagingActive({ status: 'reported' })).toBe(true)
    expect(isImagingActive({ status: 'cancelled' })).toBe(false)
  })
})
