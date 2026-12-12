import { useState, type KeyboardEvent } from 'react'
import { S, fmt } from '@/i18n'
import { UNREAD_NUMBER, formatTypedNumber, parseTypedNumber } from './typedNumber'

export interface TypedNumberOptions {
  /** `NaN` for no number. */
  value?: number
  /** Called when the field is left, or on Enter; `NaN` when it was emptied or could not be read. */
  onChange?: (value: number) => void
  minValue?: number
  maxValue?: number
  /** How many decimals the field takes; none by default. */
  decimals?: number
  /** Writes the thousands apart, for an amount. */
  grouping?: boolean
}

/** What was typed and not turned into a value yet, or could not be. */
interface Typed {
  text: string
  /** Why it was not taken. */
  refusal?: string
  /** The value beside which it was typed; unset until the parent has answered a refusal. */
  beside?: number
}

function rangeRefusal(value: number, min?: number, max?: number): string | undefined {
  const below = min != null && value < min
  const above = max != null && value > max
  if (!below && !above) return undefined
  const bound = (n: number) => formatTypedNumber(n, true)
  if (min != null && max != null) {
    return fmt(S.common.numberBetween, { min: bound(min), max: bound(max) })
  }
  return below
    ? fmt(S.common.numberAtLeast, { min: bound(min) })
    : fmt(S.common.numberAtMost, { max: bound(max as number) })
}

/**
 * The text of a numeric field. What is typed is taken as it is or refused under the field with the
 * reason, and stays on screen: never rounded, brought back inside the bounds, or read without the
 * character that was not understood.
 */
export function useTypedNumber({
  value = Number.NaN,
  onChange,
  minValue,
  maxValue,
  decimals = 0,
  grouping,
}: TypedNumberOptions) {
  const [typed, setTyped] = useState<Typed | null>(null)
  if (typed) {
    if (typed.beside === undefined) setTyped({ ...typed, beside: value })
    // Another value came in from elsewhere (a new balance, a form carried over): it is the one shown.
    else if (!Object.is(typed.beside, value)) setTyped(null)
  }

  function take() {
    if (!typed || typed.refusal) return
    if (typed.text.trim() === '') {
      setTyped(null)
      if (!Number.isNaN(value)) onChange?.(Number.NaN)
      return
    }
    const read = parseTypedNumber(typed.text, decimals)
    const refusal =
      read === undefined
        ? decimals > 0
          ? S.common.numberUnread
          : S.common.numberWhole
        : rangeRefusal(read, minValue, maxValue)
    if (read === undefined || refusal) {
      setTyped({ text: typed.text, refusal })
      if (!Number.isNaN(value)) onChange?.(Number.NaN)
      return
    }
    setTyped(null)
    if (read !== value) onChange?.(read)
  }

  return {
    refusal: typed?.refusal,
    field: {
      value: typed?.text ?? formatTypedNumber(value, grouping, grouping ? decimals : 0),
      onChange: (text: string) => setTyped({ text, beside: value }),
      onBlur: take,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') take()
      },
    },
    input: {
      inputMode: decimals > 0 ? ('decimal' as const) : ('numeric' as const),
      autoComplete: 'off',
      ...(typed?.refusal ? { [UNREAD_NUMBER]: '' } : {}),
    },
  }
}
