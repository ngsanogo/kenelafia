// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ThemeMenu } from './ThemeMenu'
import { readThemePreference } from './themePreference'

const labels = {
  menu: 'Apparence',
  light: 'Clair',
  dark: 'Sombre',
  system: 'Système',
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('dark', 'light')
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('ThemeMenu', () => {
  it('is an icon-only control that opens Clair, Sombre and Système', () => {
    render(<ThemeMenu labels={labels} />)
    const trigger = screen.getByRole('button', { name: labels.menu })
    expect(screen.queryByText(labels.menu)).not.toBeInTheDocument()
    expect(trigger.querySelector('svg')).toHaveAttribute('width', '16')
    fireEvent.click(trigger)
    const list = screen.getByRole('listbox', { name: labels.menu })
    expect(within(list).getByRole('button', { name: labels.light })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: labels.system })).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: labels.dark }))
    expect(readThemePreference()).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('does not rewrite storage when the current mode is chosen again', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<ThemeMenu labels={labels} />)
    fireEvent.click(screen.getByRole('button', { name: labels.menu }))
    fireEvent.click(screen.getByRole('button', { name: labels.light }))
    expect(setItem).not.toHaveBeenCalled()
    setItem.mockRestore()
  })
})
