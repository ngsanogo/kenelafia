// @vitest-environment jsdom
/** What the prescription form says it checks: once, and never both ways. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { PrescriptionSafetyScope } from './PrescriptionSafetyScope'

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('PrescriptionSafetyScope', () => {
  it('states the barrier scope and its limits in plain language', () => {
    render(<PrescriptionSafetyScope />)
    expect(screen.getByText(S.prescription.safetyScopeTitle)).toBeInTheDocument()
    expect(screen.getByText(S.prescription.safetyScopeBody)).toBeInTheDocument()
    expect(screen.queryByText(S.prescription.safetyDisabledTitle)).toBeNull()
  })

  it('says only that nothing is checked, in a build without the checks', () => {
    vi.stubEnv('VITE_DISABLE_CLINICAL_SAFETY', 'true')
    render(<PrescriptionSafetyScope />)
    expect(screen.getByText(S.prescription.safetyDisabledTitle)).toBeInTheDocument()
    expect(screen.getByText(S.prescription.safetyDisabledBody)).toBeInTheDocument()
    expect(screen.queryByText(S.prescription.safetyScopeTitle)).toBeNull()
  })
})
