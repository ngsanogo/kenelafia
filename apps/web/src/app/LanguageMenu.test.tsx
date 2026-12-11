// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LOCALE_STORAGE_KEY } from '@kenelafia/i18n/locale'
import { LanguageMenu } from './LanguageMenu'

const labels = { menu: 'Langues' }

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('location', { ...window.location, reload: vi.fn() })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('LanguageMenu', () => {
  it('is an icon-only control that opens Français and English', () => {
    render(<LanguageMenu labels={labels} />)
    const trigger = screen.getByRole('button', { name: labels.menu })
    expect(screen.queryByText(labels.menu)).not.toBeInTheDocument()
    expect(trigger.querySelector('svg')).toHaveAttribute('width', '14')
    fireEvent.click(trigger)
    const list = screen.getByRole('listbox', { name: labels.menu })
    expect(within(list).getByRole('button', { name: 'Français' })).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: 'English' }))
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en')
    expect(window.location.reload).toHaveBeenCalled()
  })

  it('does not reload when the current language is chosen again', () => {
    render(<LanguageMenu labels={labels} />)
    fireEvent.click(screen.getByRole('button', { name: labels.menu }))
    fireEvent.click(screen.getByRole('button', { name: 'Français' }))
    expect(window.location.reload).not.toHaveBeenCalled()
  })
})
