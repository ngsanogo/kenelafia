// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import { AmountInput, CurrencyProvider, useMoney } from './money'

afterEach(cleanup)

function Till({ start, taken, max }: { start: number; taken: (n: number) => void; max?: number }) {
  const [amount, setAmount] = useState(start)
  const money = useMoney()
  return (
    <>
      <AmountInput
        label={S.billing.amount}
        value={amount}
        maxValue={max}
        onChange={(n) => {
          taken(n)
          setAmount(n)
        }}
      />
      <output>{money(amount)}</output>
    </>
  )
}

function type(text: string) {
  const field = screen.getByRole('textbox')
  fireEvent.change(field, { target: { value: text } })
  fireEvent.blur(field)
}

describe('AmountInput', () => {
  it('takes euros with their cents, and carries whole cents', () => {
    const taken = vi.fn()
    render(
      <CurrencyProvider currency="EUR">
        <Till start={2_500} taken={taken} max={10_000} />
      </CurrencyProvider>,
    )
    const field = screen.getByLabelText(fmt(S.billing.amount, { currency: '€' }))
    expect(field).toHaveValue('25,00')

    type('19,90')
    expect(taken).toHaveBeenLastCalledWith(1_990)
    expect(field).toHaveValue('19,90')
    expect(screen.getByText(/^19,90\s€$/)).toBeInTheDocument()

    // The bound is an amount too: 100 euros, not 10 000.
    type('100,01')
    expect(taken).toHaveBeenLastCalledWith(Number.NaN)
    expect(screen.getByText(fmt(S.common.numberBetween, { min: '0', max: '100' }))).toBeInTheDocument()
  })

  it('takes whole francs, and no part of one', () => {
    const taken = vi.fn()
    render(<Till start={0} taken={taken} />)
    type('2 325')
    expect(taken).toHaveBeenLastCalledWith(2_325)
    expect(screen.getByLabelText(fmt(S.billing.amount, { currency: 'FCFA' }))).toHaveDisplayValue(
      /^2\s325$/,
    )
    type('2 325,50')
    expect(taken).toHaveBeenLastCalledWith(Number.NaN)
    expect(screen.getByText(S.common.numberWhole)).toBeInTheDocument()
  })
})
