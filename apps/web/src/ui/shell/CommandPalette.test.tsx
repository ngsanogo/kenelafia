// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { CommandPalette, buildCommandPaletteItems } from './CommandPalette'

afterEach(cleanup)

describe('buildCommandPaletteItems', () => {
  it('lists available tabs and optional actions', () => {
    const goTo = vi.fn()
    const items = buildCommandPaletteItems({
      availableTabs: ['home', 'patients', 'settings'],
      tabLabel: (id) => id,
      goTo,
      onSearchPatient: () => undefined,
    })
    expect(items.map((i) => i.id)).toEqual([
      'tab:home',
      'tab:patients',
      'tab:settings',
      'action:search-patient',
    ])
  })
})

describe('CommandPalette', () => {
  it('filters by query and runs the selected command', () => {
    const runAgenda = vi.fn()
    const onClose = vi.fn()
    render(
      <CommandPalette
        onClose={onClose}
        items={[
          { id: 'a', label: 'Agenda', group: 'screens', run: runAgenda },
          { id: 'b', label: 'Patients', group: 'screens', run: () => undefined },
        ]}
      />,
    )
    expect(screen.getByRole('dialog', { name: S.commandPalette.title })).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(S.commandPalette.placeholder), {
      target: { value: 'agen' },
    })
    expect(screen.queryByText('Patients')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Agenda' }))
    expect(onClose).toHaveBeenCalled()
    expect(runAgenda).toHaveBeenCalled()
  })

  it('says so when nothing matches', () => {
    render(
      <CommandPalette
        onClose={() => undefined}
        items={[{ id: 'a', label: 'Agenda', group: 'screens', run: () => undefined }]}
      />,
    )
    fireEvent.change(screen.getByPlaceholderText(S.commandPalette.placeholder), {
      target: { value: 'zzzz' },
    })
    expect(screen.getByRole('status')).toHaveTextContent(S.commandPalette.empty)
  })
})

describe('CommandPalette — with a keyboard and a screen reader', () => {
  const run = { agenda: vi.fn(), settings: vi.fn(), visit: vi.fn() }
  // The action comes first on purpose: what is announced must be what Enter runs, whatever the order.
  const items = [
    { id: 'visit', label: 'Nouvelle visite', group: 'actions' as const, run: run.visit },
    { id: 'agenda', label: 'Agenda', group: 'screens' as const, run: run.agenda },
    { id: 'settings', label: 'Paramètres', group: 'screens' as const, run: run.settings },
  ]

  function open(onClose = vi.fn()) {
    render(<CommandPalette onClose={onClose} items={items} />)
    // By its name, as a screen reader finds it: a placeholder is not a name.
    const field = screen.getByLabelText(S.commandPalette.title, { selector: 'input' })
    return { field, onClose }
  }

  /** The option the field says is the current one, as a screen reader follows it. */
  async function announced(field: HTMLElement): Promise<string | null | undefined> {
    await vi.waitFor(() => expect(field.getAttribute('aria-activedescendant')).toBeTruthy())
    const option = document.getElementById(field.getAttribute('aria-activedescendant')!)
    expect(option).toHaveAttribute('role', 'option')
    return option?.textContent
  }

  it('names its field, and ties it to the list it filters', async () => {
    const { field } = open()
    // A simulated click reads as a screen reader's, and React Aria then waits a frame to focus.
    await vi.waitFor(() => expect(field).toHaveFocus())
    expect(document.getElementById(field.getAttribute('aria-controls')!)).toBe(
      screen.getByRole('listbox'),
    )
  })

  it('offers options that hold no other control, in named groups', () => {
    open()
    const screens = screen.getByRole('group', { name: S.commandPalette.groupScreens })
    expect(within(screens).getAllByRole('option')).toHaveLength(2)
    const actions = screen.getByRole('group', { name: S.commandPalette.groupActions })
    expect(within(actions).getAllByRole('option')).toHaveLength(1)
    for (const option of screen.getAllByRole('option')) {
      expect(within(option).queryByRole('button')).toBeNull()
    }
  })

  it('announces the option the arrow keys reach, and Enter runs that one', async () => {
    const { field, onClose } = open()
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(await announced(field)).toBe('Agenda')
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    await vi.waitFor(async () => expect(await announced(field)).toBe('Paramètres'))
    expect(field).toHaveFocus()

    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyUp(field, { key: 'Enter' })
    await vi.waitFor(() => expect(run.settings).toHaveBeenCalledTimes(1))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(run.agenda).not.toHaveBeenCalled()
    expect(run.visit).not.toHaveBeenCalled()
  })

  it.each(['parametres', 'PARAMÈTRES', ' Paramè'])('finds « Paramètres » from %j', (query) => {
    const { field } = open()
    fireEvent.change(field, { target: { value: query } })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Paramètres'])
  })
})
