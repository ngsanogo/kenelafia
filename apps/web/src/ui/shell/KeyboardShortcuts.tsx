import { useEffect } from 'react'
import { S } from '@/i18n'
import { Kbd, ModalShell } from '@/ui/common/primitives'
import { isTypingTarget } from './typingTarget'

/**
 * The keyboard shortcuts the application really has, one line each. A shortcut added to a screen
 * gets its line here, in the same commit; a line whose shortcut is gone is a promise the screen
 * no longer keeps.
 */
const SHORTCUTS: readonly { keys: readonly string[]; label: string }[] = [
  { keys: ['?'], label: S.shortcuts.showList },
  {
    keys: [S.shortcuts.commandPaletteMod, S.shortcuts.commandPaletteKey],
    label: S.shortcuts.commandPalette,
  },
  { keys: ['/'], label: S.shortcuts.searchPatients },
  { keys: ['←', '→'], label: S.shortcuts.moveTabs },
  { keys: [S.shortcuts.keyHome, S.shortcuts.keyEnd], label: S.shortcuts.firstLastTab },
  { keys: [S.shortcuts.keyEscape], label: S.shortcuts.closeDialog },
  { keys: ['↑', '↓'], label: S.shortcuts.agendaMove },
  { keys: [S.agenda.keyEnter], label: S.shortcuts.agendaAct },
  { keys: [S.agenda.keyNew], label: S.shortcuts.agendaNew },
  { keys: [S.agenda.keyToday], label: S.shortcuts.agendaToday },
]

/**
 * `?` opens the list of shortcuts — never while typing in a field, and never over a dialog the
 * person is answering.
 */
export function useShortcutsKey(onOpen: () => void): void {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== '?' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement
      if (isTypingTarget(el) || el?.closest('[role="dialog"], [role="alertdialog"]')) return
      e.preventDefault()
      onOpen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onOpen])
}

export function KeyboardShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <ModalShell onClose={onClose} title={S.shortcuts.title}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm">
        {SHORTCUTS.map((s) => (
          <div key={s.keys.join(' ')} className="contents">
            <dt className="flex items-center gap-1">
              {s.keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </dt>
            <dd className="text-ink">{s.label}</dd>
          </div>
        ))}
      </dl>
    </ModalShell>
  )
}
