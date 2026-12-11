// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { FormItem } from '@kenelafia/domain/forms'
import { FieldRenderer } from './FieldRenderer'

/** A computed field (BMI) as the clinician reads it. */
afterEach(cleanup)

const BMI: FormItem = { linkId: 'imc', type: 'field', conceptCode: 'imc', readOnly: true }

describe('FieldRenderer — a derived number', () => {
  it('reads in the workstation’s notation, with its unit', () => {
    render(<FieldRenderer item={BMI} value={23.9} onChange={() => {}} />)
    expect(screen.getByText('23,9 kg/m²')).toBeInTheDocument()
  })

  it('a value that is not a finite number reads as no value, never "NaN"', () => {
    render(<FieldRenderer item={BMI} value={Number.NaN} onChange={() => {}} />)
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByText(/NaN/)).toBeNull()
  })
})
