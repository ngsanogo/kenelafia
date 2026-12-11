// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { KeyboardShortcutsDialog, useShortcutsKey } from './KeyboardShortcuts'

afterEach(cleanup)

function Harness({ onOpen }: { onOpen: () => void }) {
  useShortcutsKey(onOpen)
  return <input aria-label="field" />
}

describe('the ? shortcut', () => {
  it('opens the list from anywhere but a field', () => {
    const onOpen = vi.fn()
    render(<Harness onOpen={onOpen} />)
    fireEvent.keyDown(document.body, { key: '?' })
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('leaves a ? typed in a field to the field', () => {
    const onOpen = vi.fn()
    render(<Harness onOpen={onOpen} />)
    const field = screen.getByLabelText('field')
    field.focus()
    fireEvent.keyDown(field, { key: '?' })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('ignores the key with a modifier', () => {
    const onOpen = vi.fn()
    render(<Harness onOpen={onOpen} />)
    fireEvent.keyDown(document.body, { key: '?', ctrlKey: true })
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe('KeyboardShortcutsDialog', () => {
  it('lists the shortcuts the application has, with their keys', () => {
    render(<KeyboardShortcutsDialog onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: S.shortcuts.title })).toBeInTheDocument()
    expect(screen.getByText(S.shortcuts.commandPalette)).toBeInTheDocument()
    expect(screen.getByText(S.shortcuts.searchPatients)).toBeInTheDocument()
    expect(screen.getByText('/')).toBeInTheDocument()
    expect(screen.getByText(S.shortcuts.closeDialog)).toBeInTheDocument()
  })
})
