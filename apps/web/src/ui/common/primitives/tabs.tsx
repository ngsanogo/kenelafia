import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Badge } from './feedback'

/** Accessible tab strip — pairs with externally rendered tab panels. */
export interface TabItem<T extends string> {
  id: T
  label: string
  badge?: string | number
  ariaLabel?: string
  /**
   * Draw a visual break before this tab. The strip stays one row (it scrolls); the break
   * only marks where a second group starts, so a keyboard user still moves with the arrows.
   */
  groupStart?: boolean
}

/**
 * Keyboard move inside a tablist, WAI-ARIA "tabs" pattern.
 *
 * Returns the index the key asks for, or `null` when the key is not a navigation key.
 * Wraps around on the arrows (the pattern's default) and jumps to the ends on Home/End.
 * Pure and exported so the rule is testable without a DOM.
 */
export function nextTabIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

/** One tab style: the selected tab is ink with an ink bar under it; the others are the second ink. */
export function TabStrip<T extends string>({
  tabs,
  selected,
  onSelect,
  'aria-label': ariaLabel,
  className = '',
}: {
  tabs: readonly TabItem<T>[]
  selected: T
  onSelect: (id: T) => void
  'aria-label': string
  className?: string
}) {
  // Roving tabindex (only the selected tab is in the Tab order) is HALF of the WAI-ARIA tabs
  // pattern; the arrow-key handler below is the other half. It sits on each TAB, not on the
  // tablist: the tablist is deliberately not focusable, and a key handler on a non-focusable
  // element is precisely what `jsx-a11y/interactive-supports-focus` refuses — rightly, since it
  // would never fire for a keyboard user. Without it the unselected tabs (`tabIndex={-1}`) would
  // be unreachable from the keyboard. Focus follows selection (automatic activation): the panels
  // are local React state, so there is nothing expensive to defer.
  const tabRefs = useRef(new Map<T, HTMLButtonElement>())

  // `from` is the index of the tab that RECEIVED the key, not the index of the selected one. They
  // come apart the moment a controlled parent declines an `onSelect`; the WAI-ARIA pattern moves
  // relative to focus.
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, from: number) {
    const target = nextTabIndex(event.key, from, tabs.length)
    if (target === null) return
    const next = tabs[target]
    if (!next) return
    // Only now: an unhandled key must keep its default (Tab must still leave the strip).
    event.preventDefault()
    onSelect(next.id)
    tabRefs.current.get(next.id)?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`flex flex-nowrap gap-1 overflow-x-auto border-b border-line ${className}`}
    >
      {tabs.map((tab, index) => {
        const isSelected = selected === tab.id
        return (
          <span key={tab.id} className="contents">
            {tab.groupStart && index > 0 ? (
              <span
                role="presentation"
                aria-hidden
                className="mx-2 w-px shrink-0 self-stretch bg-line"
              />
            ) : null}
            <button
              ref={(el) => {
                if (el) tabRefs.current.set(tab.id, el)
                else tabRefs.current.delete(tab.id)
              }}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={isSelected}
              aria-controls={`tabpanel-${tab.id}`}
              aria-label={tab.ariaLabel}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`-mb-px inline-flex min-h-10 shrink-0 items-center gap-2 border-b-2 px-3 text-sm transition-colors ${
                isSelected
                  ? 'border-ink font-semibold text-ink'
                  : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {tab.label}
              {tab.badge != null ? (
                <>
                  {/* A real space: flex `gap` does not put text between label and badge, so axe
                      saw a glued "Label1" and rejected aria-label "Label, 1 …" (WCAG 2.5.3). */}{' '}
                  <Badge tone="error" className="tabular-nums">
                    {tab.badge}
                  </Badge>
                </>
              ) : null}
            </button>
          </span>
        )
      })}
    </div>
  )
}

/** Wrapper for tab panel content controlled by TabStrip. */
export function TabPanel({
  tabId,
  selected,
  children,
  className = '',
}: {
  tabId: string
  selected: string
  children: ReactNode
  className?: string
}) {
  if (selected !== tabId) return null
  return (
    <div
      role="tabpanel"
      id={`tabpanel-${tabId}`}
      aria-labelledby={`tab-${tabId}`}
      tabIndex={0}
      className={className}
    >
      {children}
    </div>
  )
}

/** Single-choice group — view modes, locale picker, filters. The chosen one is a well in ink. */
export function SegmentedControl<T extends string>({
  options,
  selected,
  onSelect,
  'aria-label': ariaLabel,
  size = 'sm',
  className = '',
}: {
  options: readonly { id: T; label: string }[]
  selected: T
  onSelect: (id: T) => void
  'aria-label': string
  size?: 'sm' | 'md'
  className?: string
}) {
  const sizeClass = size === 'md' ? 'min-h-10 px-3 text-sm' : 'min-h-8 px-3 text-sm'
  return (
    <div role="group" aria-label={ariaLabel} className={`flex flex-wrap gap-1 ${className}`}>
      {options.map((opt) => {
        const active = selected === opt.id
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(opt.id)}
            className={`rounded-md transition-colors ${sizeClass} ${
              active
                ? 'bg-fill-strong font-semibold text-ink'
                : 'text-muted hover:bg-fill hover:text-ink'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
