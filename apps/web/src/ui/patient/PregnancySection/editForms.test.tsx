// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { ClosePregnancyForm } from './editForms'

afterEach(cleanup)

it('closes no pregnancy on a delivery dated after today', () => {
  const onSubmit = vi.fn(async () => {})
  render(<ClosePregnancyForm onSubmit={onSubmit} onCancel={() => {}} />)
  const day = screen.getByLabelText(S.pregnancy.deliveryDate)

  fireEvent.change(day, { target: { value: '2999-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: S.pregnancy.close }))
  expect(screen.getByRole('alert')).toHaveTextContent(S.pregnancy.deliveryDateInvalid)
  expect(onSubmit).not.toHaveBeenCalled()

  fireEvent.change(day, { target: { value: '2026-04-12' } })
  fireEvent.click(screen.getByRole('button', { name: S.pregnancy.close }))
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ deliveryDate: '2026-04-12' }))
})
