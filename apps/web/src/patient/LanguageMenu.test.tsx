// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { patientFr } from '@kenelafia/i18n/patient/fr'
import { LOCALE_STORAGE_KEY } from '@kenelafia/i18n/locale'
import { LanguageMenu } from './LanguageMenu'

describe('LanguageMenu (patient wrap)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('location', { ...window.location, reload: vi.fn() })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('exposes the patient Langues label on an icon-only trigger', () => {
    render(<LanguageMenu />)
    const trigger = screen.getByRole('button', { name: patientFr.languageMenu })
    expect(screen.queryByText(patientFr.languageMenu)).not.toBeInTheDocument()
    fireEvent.click(trigger)
    const list = screen.getByRole('listbox', { name: patientFr.languageMenu })
    fireEvent.click(within(list).getByRole('button', { name: 'English' }))
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en')
    expect(window.location.reload).toHaveBeenCalled()
  })
})
