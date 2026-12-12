// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, typedDayInWords } from '@/ui/agenda/agendaFormat'
import { DateField } from './primitives'

const LAST = '2026-12-12'

function Form({ start = '', onSubmit = () => {} }: { start?: string; onSubmit?: () => void }) {
  const [day, setDay] = useState(start)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <DateField label="Jour" value={day} onChange={setDay} max={LAST} isRequired />
      <button type="submit">ok</button>
    </form>
  )
}
const field = () => screen.getByLabelText(/^Jour/)

describe('DateField', () => {
  afterEach(cleanup)

  it('says in words the day the browser understood, and ties it to the field', () => {
    render(<Form />)
    expect(field()).not.toHaveAccessibleDescription()
    // `04/12` typed in an English browser.
    fireEvent.change(field(), { target: { value: '2026-04-12' } })
    expect(field()).toHaveAccessibleDescription('dimanche 12 avril 2026')
  })

  it('waits for a whole year, and reads the day of a day and time', () => {
    expect(typedDayInWords('0202-12-04')).toBeUndefined()
    expect(typedDayInWords('')).toBeUndefined()
    expect(typedDayInWords('2026-12-04T23:30')).toBe('vendredi 4 décembre 2026')
  })

  it('refuses a day after the last one allowed, and an empty one, in its own words', async () => {
    const onSubmit = vi.fn()
    render(<Form onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'ok' }))
    expect(await screen.findByText(S.validation.dateRequired)).toBeInTheDocument()

    fireEvent.change(field(), { target: { value: '2026-12-13' } })
    fireEvent.click(screen.getByRole('button', { name: 'ok' }))
    expect(
      await screen.findByText(fmt(S.validation.dateTooLate, { date: formatRecordedDate(LAST) })),
    ).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.change(field(), { target: { value: LAST } })
    fireEvent.click(screen.getByRole('button', { name: 'ok' }))
    expect(onSubmit).toHaveBeenCalledOnce()
  })
})
