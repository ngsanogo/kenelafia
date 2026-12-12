// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import { NumberInput } from './primitives'
import { focusUnreadNumber } from './typedNumber'

/** The browser of these tests speaks English (`navigator.language`), the interface French. */

afterEach(cleanup)

type Props = Omit<Parameters<typeof NumberInput>[0], 'label' | 'value' | 'onChange'>

function Harness({
  start = Number.NaN,
  taken,
  ...props
}: Props & { start?: number; taken: (n: number) => void }) {
  const [value, setValue] = useState(start)
  return (
    <>
      <NumberInput
        {...props}
        label="Mesure"
        value={value}
        onChange={(n) => {
          taken(n)
          setValue(n)
        }}
      />
      <button type="button" onClick={() => setValue(12)}>
        douze
      </button>
    </>
  )
}

const field = () => screen.getByRole<HTMLInputElement>('textbox')

function type(text: string) {
  fireEvent.change(field(), { target: { value: text } })
  fireEvent.blur(field())
}

describe('NumberInput', () => {
  it.each(['37,5', '37.5'])('takes %s as thirty-seven and a half', (text) => {
    const taken = vi.fn()
    render(<Harness decimals={20} taken={taken} />)
    type(text)
    expect(taken.mock.calls).toEqual([[37.5]])
    expect(field()).toHaveValue('37,5')
  })

  it('takes the value on Enter, before the form is sent', () => {
    const taken = vi.fn()
    render(<Harness taken={taken} />)
    fireEvent.change(field(), { target: { value: '120' } })
    expect(taken).not.toHaveBeenCalled()
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(taken.mock.calls).toEqual([[120]])
  })

  it('keeps what it cannot read on screen, says why, and takes no value', () => {
    const taken = vi.fn()
    render(<Harness start={8} taken={taken} />)
    type('7,5')
    expect(taken.mock.calls).toEqual([[Number.NaN]])
    expect(field()).toHaveValue('7,5')
    expect(field()).toBeInvalid()
    expect(screen.getByText(S.common.numberWhole)).toBeInTheDocument()
    // Left a second time, it is neither read again nor forgotten.
    fireEvent.blur(field())
    expect(field()).toHaveValue('7,5')

    type('7')
    expect(taken).toHaveBeenLastCalledWith(7)
    expect(field()).toBeValid()
    expect(screen.queryByText(S.common.numberWhole)).toBeNull()
  })

  it('refuses a value outside the bounds instead of bringing it back inside', () => {
    const taken = vi.fn()
    render(<Harness minValue={0} maxValue={10} taken={taken} />)
    type('11')
    expect(field()).toHaveValue('11')
    expect(screen.getByText(fmt(S.common.numberBetween, { min: '0', max: '10' }))).toBeInTheDocument()
    expect(taken).not.toHaveBeenCalledWith(10)
  })

  it('does not change under the arrows or the wheel', () => {
    const taken = vi.fn()
    render(<Harness start={120} taken={taken} />)
    field().focus()
    fireEvent.keyDown(field(), { key: 'ArrowUp' })
    fireEvent.wheel(field(), { deltaY: 100 })
    fireEvent.blur(field())
    expect(taken).not.toHaveBeenCalled()
    expect(field()).toHaveValue('120')
  })

  it('shows a value that comes from elsewhere over a text it refused', () => {
    render(<Harness taken={() => {}} />)
    type('abc')
    expect(field()).toBeInvalid()
    fireEvent.click(screen.getByRole('button', { name: 'douze' }))
    expect(field()).toHaveValue('12')
    expect(field()).toBeValid()
  })

  it('stops the form it belongs to, and is found by a save that is not one', () => {
    const { container } = render(
      <form>
        <Harness taken={() => {}} />
      </form>,
    )
    const form = container.querySelector('form')
    expect(focusUnreadNumber(container)).toBe(false)
    type('douze')
    expect(form?.checkValidity()).toBe(false)
    expect(focusUnreadNumber(container)).toBe(true)
    expect(field()).toHaveFocus()
    type('12')
    expect(form?.checkValidity()).toBe(true)
    expect(focusUnreadNumber(container)).toBe(false)
  })
})
