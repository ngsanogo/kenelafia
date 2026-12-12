import { createContext, useContext, type ReactNode } from 'react'
import { currencyDigits, DEFAULT_CURRENCY, toMajorUnits, toMinorUnits } from '@kenelafia/api-contract'
import { fmt } from '@/i18n'
import { NumberInput } from './primitives'
import { currencySymbol, moneyText } from './moneyText'

const CurrencyContext = createContext(DEFAULT_CURRENCY)

/** Gives the open facility's currency to every amount written or typed under it. */
export function CurrencyProvider({
  currency = DEFAULT_CURRENCY,
  children,
}: {
  currency?: string
  children: ReactNode
}) {
  return <CurrencyContext.Provider value={currency}>{children}</CurrencyContext.Provider>
}

/** The open facility's currency code. */
export function useCurrency(): string {
  return useContext(CurrencyContext)
}

/** Writes an amount of the open facility: `money(12500)` → `12 500 FCFA`. */
export function useMoney(): (amount: number) => string {
  const currency = useCurrency()
  return (amount) => moneyText(amount, currency)
}

/** Names the open facility's currency in a heading or a field label that says `{currency}`. */
export function useAmountLabel(): (label: string) => string {
  const currency = useCurrency()
  return (label) => fmt(label, { currency: currencySymbol(currency) })
}

/**
 * A field that takes an amount. It is typed in the currency's main unit, with its decimals; `value`
 * and `onChange` carry the stored integer, `NaN` when there is none.
 */
export function AmountInput({
  label,
  description,
  value,
  onChange,
  minValue = 0,
  maxValue,
  isDisabled,
  isRequired,
}: {
  label: string
  description?: string
  value: number
  onChange: (amount: number) => void
  minValue?: number
  maxValue?: number
  isDisabled?: boolean
  isRequired?: boolean
}) {
  const currency = useCurrency()
  const amountLabel = useAmountLabel()
  return (
    <NumberInput
      label={amountLabel(label)}
      description={description}
      value={toMajorUnits(value, currency)}
      onChange={(written) => onChange(toMinorUnits(written, currency))}
      minValue={toMajorUnits(minValue, currency)}
      maxValue={maxValue === undefined ? undefined : toMajorUnits(maxValue, currency)}
      decimals={currencyDigits(currency)}
      grouping
      isDisabled={isDisabled}
      isRequired={isRequired}
    />
  )
}
