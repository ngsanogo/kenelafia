// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { FormItem } from '@kenelafia/domain/forms'
import { S } from '@/i18n'
import { FieldRenderer } from './FieldRenderer'

/** Measure field: unit beside value; required empty says what to do; flagged value is announced. */

const weight: FormItem = { linkId: 'poids', type: 'field', conceptCode: 'poids', required: true }

afterEach(cleanup)

describe('FieldRenderer — a measure', () => {
  it('writes the unit beside the value, and names it to a screen reader', () => {
    render(<FieldRenderer item={weight} value={71} onChange={() => {}} />)
    expect(screen.getByRole('textbox', { name: /^Poids\s*\(kg\)/ })).toHaveValue('71')
    expect(screen.getByText('kg')).toBeInTheDocument()
  })

  it('says what to do under an empty required field, and marks the field invalid', () => {
    render(
      <FieldRenderer
        item={weight}
        value={undefined}
        error={S.encounter.fieldRequired}
        onChange={() => {}}
      />,
    )
    expect(screen.getByText(S.encounter.fieldRequired)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /Poids/ })).toHaveAttribute('aria-invalid', 'true')
  })

  it('writes the word of a flagged value under it, as the field’s description', () => {
    render(
      <FieldRenderer
        item={weight}
        value={71}
        flag={{ tone: 'alert', word: S.encounter.levelCritical }}
        onChange={() => {}}
      />,
    )
    expect(screen.getByRole('textbox', { name: /Poids/ })).toHaveAccessibleDescription(
      S.encounter.levelCritical,
    )
  })

  it.each(['9,4', '9.4'])('takes %s typed on any keyboard as the same measure', (text) => {
    const onChange = vi.fn()
    render(<FieldRenderer item={weight} value={undefined} onChange={onChange} />)
    const field = screen.getByRole('textbox', { name: /Poids/ })
    fireEvent.change(field, { target: { value: text } })
    fireEvent.blur(field)
    expect(onChange.mock.calls).toEqual([[9.4]])
  })

  it('takes no measure from a text that can be read two ways', () => {
    const onChange = vi.fn()
    render(<FieldRenderer item={weight} value={9} onChange={onChange} />)
    const field = screen.getByRole('textbox', { name: /Poids/ })
    fireEvent.change(field, { target: { value: '9.400' } })
    fireEvent.blur(field)
    expect(onChange.mock.calls).toEqual([[undefined]])
    expect(screen.getByText(S.common.numberUnread)).toBeInTheDocument()
  })

  it('shows no flag and no error when there is none', () => {
    render(<FieldRenderer item={weight} value={71} onChange={() => {}} />)
    expect(screen.queryByText(S.encounter.levelCritical)).toBeNull()
    expect(screen.queryByText(S.encounter.fieldRequired)).toBeNull()
  })
})
