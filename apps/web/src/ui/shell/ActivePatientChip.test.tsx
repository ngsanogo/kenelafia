// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ActivePatientChip } from './ActivePatientChip'
import { S, fmt } from '@/i18n'

afterEach(cleanup)

describe('ActivePatientChip', () => {
  it('names the patient without truncation and returns to the chart', () => {
    const onOpen = vi.fn()
    const onDismiss = vi.fn()
    const name = 'Fatoumata Coulibaly Diarra'
    render(<ActivePatientChip name={name} onOpen={onOpen} onDismiss={onDismiss} />)

    expect(screen.getByText(name)).toBeInTheDocument()
    expect(screen.getByText(name).className).not.toMatch(/truncate/)

    fireEvent.click(
      screen.getByRole('button', {
        name: `${S.header.activePatient} ${name}. ${fmt(S.header.activePatientReturn, { name })}`,
      }),
    )
    expect(onOpen).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: S.header.activePatientDismiss }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
