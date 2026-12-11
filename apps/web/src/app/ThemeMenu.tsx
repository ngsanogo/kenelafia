/** Labels passed in so the patient bundle never pulls clinical strings. */
import { useEffect, useId, useRef, useState } from 'react'
import { readThemePreference, writeThemePreference, type ThemePreference } from './themePreference'

export type ThemeMenuLabels = {
  menu: string
  light: string
  dark: string
  system: string
}

const ORDER: readonly ThemePreference[] = ['light', 'dark', 'system']

function ThemeIcon({ id }: { id: ThemePreference }) {
  // Explicit width/height so a missing utility class cannot inflate the SVG.
  if (id === 'dark') {
    return (
      <svg viewBox="0 0 16 16" width={16} height={16} className="size-4 shrink-0" aria-hidden>
        <path fill="currentColor" d="M12.5 10.2A5.5 5.5 0 0 1 5.8 3.5 5.5 5.5 0 1 0 12.5 10.2Z" />
      </svg>
    )
  }
  if (id === 'system') {
    return (
      <svg
        viewBox="0 0 16 16"
        width={16}
        height={16}
        className="size-4 shrink-0"
        fill="none"
        aria-hidden
      >
        <rect x="2" y="3" width="12" height="8" rx="1.2" stroke="currentColor" strokeWidth="1.25" />
        <path d="M6 13h4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} className="size-4 shrink-0" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="2.5" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M8 2.5v1.2M8 12.3v1.2M2.5 8h1.2M12.3 8h1.2M4.1 4.1l.85.85M11.05 11.05l.85.85M11.9 4.1l-.85.85M4.95 11.05l-.85.85"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function ThemeMenu({ labels }: { labels: ThemeMenuLabels }) {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState<ThemePreference>(() => readThemePreference())
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listId = useId()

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

  function labelFor(id: ThemePreference): string {
    return id === 'light' ? labels.light : id === 'dark' ? labels.dark : labels.system
  }

  function choose(id: ThemePreference) {
    closeMenu(true)
    if (id === current) return
    writeThemePreference(id)
    setCurrent(id)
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
        <ThemeIcon id={current} />
      </button>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={labels.menu}
          className="absolute end-0 z-overlay mt-1 min-w-28 overflow-hidden rounded border border-line bg-surface py-1 shadow-overlay"
        >
          {ORDER.map((id) => {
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
                  <ThemeIcon id={id} />
                  <span className="flex-1">{labelFor(id)}</span>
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
