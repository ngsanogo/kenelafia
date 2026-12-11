// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { FieldRenderer } from './FieldRenderer'
import { GENERAL_DIAGNOSIS_CONCEPT_CODE } from '@/clinical/diagnosisCatalogGeneral'
import type { FormItem } from '@kenelafia/domain/forms'

/**
 * `search` widget wiring: combobox, label display, groups, filter-as-you-type, stores local CODE.
 */

const item: FormItem = {
  linkId: GENERAL_DIAGNOSIS_CONCEPT_CODE,
  type: 'field',
  conceptCode: GENERAL_DIAGNOSIS_CONCEPT_CODE,
}

afterEach(cleanup)

describe('FieldRenderer — searchable coded diagnosis (search widget)', () => {
  it('renders a combobox for a searchable coded concept', () => {
    render(<FieldRenderer item={item} value="" onChange={() => {}} />)
    expect(screen.getByRole('combobox')).toBeInTheDocument()
  })

  it('shows the selected diagnosis by its label', () => {
    render(<FieldRenderer item={item} value="PALUDISME" onChange={() => {}} />)
    expect(screen.getByRole('combobox')).toHaveValue('Paludisme')
  })

  it('filters options as you type and stores the local code on selection', () => {
    // React Aria uses scrollIntoView (absent in jsdom).
    Element.prototype.scrollIntoView = vi.fn()
    const onChange = vi.fn()
    render(<FieldRenderer item={item} value="" onChange={onChange} />)
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'diabete type 2' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' }) // open the listbox (keyboard-first)

    const option = screen.getByRole('option', { name: /Diabète de type 2/ })
    expect(option).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Paludisme/ })).not.toBeInTheDocument()

    fireEvent.click(option)
    expect(onChange).toHaveBeenCalledWith('DIABETE-TYPE-2')
  })

  it('groups the options under the catalogue’s own groups', () => {
    Element.prototype.scrollIntoView = vi.fn()
    render(<FieldRenderer item={item} value="" onChange={() => {}} />)
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'palu' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })

    // Assert the group role — React Aria labels it for screen readers.
    const group = screen.getByRole('group', { name: 'Fièvres et infections' })
    expect(within(group).getByRole('option', { name: 'Paludisme' })).toBeInTheDocument()
  })

  it('highlights the option the arrow keys reach while focus stays in the field', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    render(<FieldRenderer item={item} value="" onChange={() => {}} />)
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'palu' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })

    await vi.waitFor(() => expect(input.getAttribute('aria-activedescendant')).toBeTruthy())
    const option = document.getElementById(input.getAttribute('aria-activedescendant')!)
    expect(option).toHaveAttribute('role', 'option')
    expect(option).toHaveAttribute('data-focused')
    // The field keeps DOM focus; `focus:` on the option never paints. Use `data-focused`.
    // Weaker than selected so a stored diagnosis stays distinct from the arrow-key choice.
    expect(option?.className).toMatch(/data-focused:bg-fill(?:\s|$)/)
    expect(option?.className).not.toMatch(/data-focused:bg-fill-strong/)
    expect(option?.className).not.toMatch(/(?:^|\s)focus:bg-/)
  })
})
