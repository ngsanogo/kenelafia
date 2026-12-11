// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { CodedCriterionPicker } from './CodedCriterionPicker'
import { allergenCriterionOptions } from '@/clinical/allergyCatalog'
import { S } from '@/i18n'

afterEach(() => cleanup())

function renderAllergenPicker(selected: Set<string>, onChange = vi.fn()) {
  render(
    <CodedCriterionPicker
      legend={S.cohort.allergens}
      placeholder={S.cohort.allergenSearchPlaceholder}
      suggestionsId="cohort-allergen-suggestions"
      suggestionsLabel={S.cohort.allergenSuggestions}
      hint={S.cohort.allergenPickerHint}
      removeLabel={S.cohort.allergenRemove}
      answers={allergenCriterionOptions()}
      selected={selected}
      onChange={onChange}
    />,
  )
  return onChange
}

describe('CodedCriterionPicker (allergens)', () => {
  it('folds accents when searching, and offers the matching allergen', () => {
    renderAllergenPicker(new Set())
    const input = screen.getByPlaceholderText(S.cohort.allergenSearchPlaceholder)
    fireEvent.change(input, { target: { value: 'penicill' } })
    expect(screen.getByRole('option', { name: /Pénicilline/i })).toBeInTheDocument()
  })

  it('adds the selected allergen (local code)', () => {
    const onChange = renderAllergenPicker(new Set())
    const input = screen.getByPlaceholderText(S.cohort.allergenSearchPlaceholder)
    fireEvent.change(input, { target: { value: 'penicill' } })
    fireEvent.click(screen.getByRole('option', { name: /Pénicilline/i }))
    expect(onChange).toHaveBeenCalledWith(new Set(['PENICILLINE']))
  })

  it('removes the selected allergen', () => {
    const onChange = renderAllergenPicker(new Set(['PENICILLINE']))
    fireEvent.click(
      screen.getByRole('button', {
        name: S.cohort.allergenRemove.replace('{label}', 'Pénicilline'),
      }),
    )
    expect(onChange).toHaveBeenCalledWith(new Set())
  })

  it('never offers the AUTRE catch-all (free-text substance)', () => {
    expect(allergenCriterionOptions().some((a) => a.code === 'AUTRE')).toBe(false)
  })
})
