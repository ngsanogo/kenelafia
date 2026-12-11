// @vitest-environment jsdom
/** Pins that both title and body of the safety-scope notice are rendered. */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { PrescriptionSafetyScope } from './PrescriptionSafetyScope'

describe('PrescriptionSafetyScope', () => {
  it('states the barrier scope and its limits in plain language', () => {
    render(<PrescriptionSafetyScope />)
    expect(screen.getByText(S.prescription.safetyScopeTitle)).toBeInTheDocument()
    expect(screen.getByText(S.prescription.safetyScopeBody)).toBeInTheDocument()
  })
})
