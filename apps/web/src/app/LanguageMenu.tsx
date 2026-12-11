/** Labels are passed in so the patient bundle never pulls clinical strings. */
import { useEffect, useId, useRef, useState } from 'react'
import {
  getActiveLocale,
  LOCALE_IDS,
  LOCALE_META,
  writeStoredLocale,
  type LocaleId,
} from '@kenelafia/i18n/locale'

export type LanguageMenuLabels = {
  menu: string
}

function Flag({ id }: { id: LocaleId }) {
  // Explicit width/height so a missing utility class cannot inflate the SVG.
  if (id === 'fr') {
    return (
      <svg viewBox="0 0 3 2" width={14} height={10} className="h-2 w-3 shrink-0 rounded-sm" aria-hidden>
        <rect width="1" height="2" fill="#002395" />
        <rect x="1" width="1" height="2" fill="#fff" />
        <rect x="2" width="1" height="2" fill="#ed2939" />
      </svg>
    )
  }
  // en-GB: Union Jack, not a US flag.
  return (
    <svg viewBox="0 0 60 30" width={14} height={10} className="h-2 w-3 shrink-0 rounded-sm" aria-hidden>
      <rect width="60" height="30" fill="#012169" />
      <path d="M0 0 L60 30 M60 0 L0 30" stroke="#fff" strokeWidth="6" />
      <path d="M0 0 L60 30 M60 0 L0 30" stroke="#C8102E" strokeWidth="2" />
      <path d="M30 0 V30 M0 15 H60" stroke="#fff" strokeWidth="10" />
      <path d="M30 0 V30 M0 15 H60" stroke="#C8102E" strokeWidth="6" />
    </svg>
  )
}

export function LanguageMenu({ labels }: { labels: LanguageMenuLabels }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const current = getActiveLocale()

  function closeMenu(restoreFocus: boolean) {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu(true)
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function choose(id: LocaleId) {
    closeMenu(true)
    if (id === current) return
    writeStoredLocale(id)
    window.location.reload()
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        className="inline-flex size-11 items-center justify-center rounded text-muted transition-colors hover:bg-fill hover:text-ink"
        aria-label={labels.menu}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <Flag id={current} />
      </button>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={labels.menu}
          className="absolute end-0 z-overlay mt-1 min-w-28 overflow-hidden rounded border border-line bg-surface py-1 shadow-overlay"
        >
          {LOCALE_IDS.map((id) => {
            const selected = id === current
            return (
              <li key={id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  className={`flex w-full items-center gap-2 px-2 py-2 text-left text-xs transition-colors hover:bg-fill ${
                    selected ? 'font-medium text-accent' : 'font-normal text-ink'
                  }`}
                  onClick={() => choose(id)}
                >
                  <Flag id={id} />
                  <span className="flex-1">{LOCALE_META[id].label}</span>
                  {selected ? (
                    <span className="text-xs text-accent" aria-hidden>
                      ✓
                    </span>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
