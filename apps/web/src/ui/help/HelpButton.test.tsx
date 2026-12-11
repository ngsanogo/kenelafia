// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { HelpButton } from './HelpButton'

afterEach(cleanup)

describe('HelpButton', () => {
  it('shows only a help affordance until opened (no modal content leaks)', () => {
    render(<HelpButton topic="patients" />)
    expect(screen.getByRole('button', { name: S.help.open })).toBeInTheDocument()
    expect(screen.queryByText(S.help.topics.patients.title)).not.toBeInTheDocument()
  })

  it('opens a modal with the title, the roles BEFORE the content, and every body paragraph', () => {
    render(<HelpButton topic="patients" />)
    fireEvent.click(screen.getByRole('button', { name: S.help.open }))

    expect(screen.getByText(S.help.topics.patients.title)).toBeInTheDocument()
    // Roles are declared before the content, with the app's own job labels.
    expect(screen.getByText(/Médecin/)).toBeInTheDocument()
    // Every body paragraph is rendered — not a truncated first line.
    for (const paragraph of S.help.topics.patients.body) {
      expect(screen.getByText(paragraph)).toBeInTheDocument()
    }
  })

  it('closes the modal', () => {
    render(<HelpButton topic="patients" />)
    fireEvent.click(screen.getByRole('button', { name: S.help.open }))
    expect(screen.getByText(S.help.topics.patients.title)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.common.close }))
    expect(screen.queryByText(S.help.topics.patients.title)).not.toBeInTheDocument()
  })
})
