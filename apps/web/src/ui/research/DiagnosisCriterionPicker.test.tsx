// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { DiagnosisCriterionPicker } from './DiagnosisCriterionPicker'
import { S } from '@/i18n'

afterEach(() => cleanup())

describe('DiagnosisCriterionPicker', () => {
  it('includes general-care diagnoses beyond the obstetric set', () => {
    render(<DiagnosisCriterionPicker selected={new Set()} onChange={() => {}} />)
    const input = screen.getByPlaceholderText(S.cohort.diagnosisSearchPlaceholder)
    expect(input).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'paludisme' } })
    // The exact name: "paludisme" also matches the falciparum and severe malaria rows.
    expect(screen.getByRole('option', { name: 'Paludisme' })).toBeInTheDocument()
  })

  it('adds a selected diagnosis chip', () => {
    const onChange = vi.fn()
    render(<DiagnosisCriterionPicker selected={new Set()} onChange={onChange} />)
    const input = screen.getByPlaceholderText(S.cohort.diagnosisSearchPlaceholder)
    fireEvent.change(input, { target: { value: 'paludisme' } })
    fireEvent.click(screen.getByRole('option', { name: 'Paludisme' }))
    expect(onChange).toHaveBeenCalledWith(new Set(['PALUDISME']))
  })

  it('removes a selected diagnosis chip', () => {
    const onChange = vi.fn()
    render(<DiagnosisCriterionPicker selected={new Set(['PALUDISME'])} onChange={onChange} />)
    fireEvent.click(
      screen.getByRole('button', {
        name: S.cohort.diagnosisRemove.replace('{label}', 'Paludisme'),
      }),
    )
    expect(onChange).toHaveBeenCalledWith(new Set())
  })
})
