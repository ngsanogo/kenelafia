import { useEffect, useState } from 'react'
import {
  Autocomplete,
  Header,
  Input,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  TextField,
} from 'react-aria-components'
import { foldText } from '@/forms/codedSearch'
import { S } from '@/i18n'
import { ModalShell } from '@/ui/common/primitives'
import type { WorkspaceTabId } from './TopBar'
import { isTypingTarget } from './typingTarget'

export interface CommandPaletteItem {
  id: string
  label: string
  group: 'screens' | 'actions'
  keywords?: string
  run: () => void
}

/**
 * Cmd/Ctrl+K palette: jump to a screen or a frequent action without leaving the keyboard.
 * Empty search shows every destination; typing filters by label and keywords, accents aside. The
 * focus stays in the field: the arrow keys move through the options, the field tells a screen
 * reader which one is current, and Enter runs it. Escape closes (ModalShell).
 */
export function CommandPalette({
  items,
  onClose,
}: {
  items: readonly CommandPaletteItem[]
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const folded = foldText(query)
  const filtered = items.filter((item) =>
    foldText(`${item.label} ${item.keywords ?? ''}`).includes(folded),
  )
  const groups = [
    { id: 'screens', heading: S.commandPalette.groupScreens },
    { id: 'actions', heading: S.commandPalette.groupActions },
  ]
    .map((group) => ({ ...group, items: filtered.filter((item) => item.group === group.id) }))
    .filter((group) => group.items.length > 0)

  return (
    <ModalShell onClose={onClose} title={S.commandPalette.title} size="md">
      <div className="flex flex-col gap-3 px-6 pb-6">
        <Autocomplete inputValue={query} onInputChange={setQuery}>
          {/* Not a SearchField: there, Escape first empties the field instead of closing. */}
          <TextField aria-label={S.commandPalette.title} autoFocus>
            <Input
              type="search"
              placeholder={S.commandPalette.placeholder}
              className="min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill px-3 py-2 text-base text-ink placeholder:text-muted"
            />
          </TextField>
          <ListBox
            aria-label={S.commandPalette.title}
            className="max-h-72 overflow-y-auto outline-none"
            onAction={(id) => {
              const item = filtered.find((candidate) => candidate.id === id)
              if (!item) return
              onClose()
              item.run()
            }}
          >
            {groups.map((group) => (
              <ListBoxSection key={group.id} id={group.id} className="mb-2">
                <Header className="px-2 py-1 text-xs font-semibold tracking-wide text-muted uppercase">
                  {group.heading}
                </Header>
                {/* `data-focused`, not `focus:`: the focus itself stays in the field. */}
                {group.items.map((item) => (
                  <ListBoxItem
                    key={item.id}
                    id={item.id}
                    textValue={item.label}
                    className="cursor-pointer rounded-md px-3 py-2 text-left text-sm text-ink outline-none hover:bg-fill data-focused:bg-fill-strong"
                  >
                    {item.label}
                  </ListBoxItem>
                ))}
              </ListBoxSection>
            ))}
          </ListBox>
        </Autocomplete>
        {/* Always there, so that a screen reader announces the text when it appears. */}
        <div role="status">
          {groups.length === 0 ? (
            <p className="px-1 py-3 text-sm text-muted">{S.commandPalette.empty}</p>
          ) : null}
        </div>
      </div>
    </ModalShell>
  )
}

/**
 * Opens the command palette on Mod+K — never while typing in a field, and never over another
 * dialog (except that the palette itself is the dialog).
 */
export function useCommandPaletteKey(onOpen: () => void): void {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey) return
      if (e.defaultPrevented) return
      const el = document.activeElement
      if (isTypingTarget(el) && !(e.metaKey || e.ctrlKey)) return
      // Mod+K wins over a focused field: clinicians expect the palette from anywhere.
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return
      e.preventDefault()
      onOpen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onOpen])
}

/** Build the palette destinations from the shell's current navigation surface. */
export function buildCommandPaletteItems(input: {
  availableTabs: readonly WorkspaceTabId[]
  tabLabel: (id: WorkspaceTabId) => string
  goTo: (id: WorkspaceTabId) => void
  onSearchPatient?: () => void
  onNewVisit?: () => void
}): CommandPaletteItem[] {
  const screens: CommandPaletteItem[] = input.availableTabs.map((id) => ({
    id: `tab:${id}`,
    label: input.tabLabel(id),
    group: 'screens',
    run: () => input.goTo(id),
  }))
  const actions: CommandPaletteItem[] = []
  if (input.onSearchPatient) {
    actions.push({
      id: 'action:search-patient',
      label: S.commandPalette.searchPatient,
      group: 'actions',
      keywords: 'patient dossier',
      run: input.onSearchPatient,
    })
  }
  if (input.onNewVisit) {
    actions.push({
      id: 'action:new-visit',
      label: S.commandPalette.newVisit,
      group: 'actions',
      keywords: 'consultation visite',
      run: input.onNewVisit,
    })
  }
  return [...screens, ...actions]
}
