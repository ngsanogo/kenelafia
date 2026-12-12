// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { Field, NumberInput } from './primitives'

function Form({ onSubmit }: { onSubmit: () => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [count, setCount] = useState(Number.NaN)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <Field label="Nom" value={name} onChange={setName} isRequired />
      <Field label="Contact" type="email" value={email} onChange={setEmail} />
      <NumberInput label="Nombre" value={count} onChange={setCount} isRequired />
      <button type="submit">ok</button>
    </form>
  )
}

const type = (label: RegExp, value: string) => {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}
const send = () => fireEvent.click(screen.getByRole('button', { name: 'ok' }))

describe('what the browser refuses by itself', () => {
  afterEach(cleanup)

  it('is said in the language of the screen, under the field it is about', async () => {
    const onSubmit = vi.fn()
    render(<Form onSubmit={onSubmit} />)
    type(/^Contact/, 'nom@')
    send()
    expect(await screen.findByText(S.validation.emailIncomplete)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Nom\b/)).toHaveAccessibleDescription(S.common.required)
    expect(screen.getByLabelText(/^Nombre/)).toHaveAccessibleDescription(S.common.required)
    expect(onSubmit).not.toHaveBeenCalled()

    type(/^Nom\b/, 'Cabinet')
    type(/^Contact/, 'nom@example.org')
    type(/^Nombre/, '3')
    send()
    expect(onSubmit).toHaveBeenCalledOnce()
  })
})
