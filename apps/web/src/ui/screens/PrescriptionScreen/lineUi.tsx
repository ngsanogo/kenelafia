import { type ReactNode } from 'react'
import { FIELD_CLASS_COMPACT, SEARCH_WELL_CLASS } from '@/ui/common/primitives'

/** Compact field well for Rx line grids (`text-sm`); full-page forms stay on `FIELD_CLASS`. */
export const CELL = FIELD_CLASS_COMPACT

/** A one-row text area that grows with what is typed: a long dose wraps, it is never cut off. */
export const GROW = 'resize-none field-sizing-content'

/** The search box: a well with its icon; focus is drawn on the well, around the icon too. */
export const SEARCH_WELL = SEARCH_WELL_CLASS

/**
 * Number, medication, dose, route, frequency, duration, quantity, remove. Shared by the head row
 * and every line so a column reads straight down; one column on a phone.
 */
export const LINE_GRID =
  'grid gap-x-3 gap-y-2 md:grid-cols-[1.5rem_minmax(0,4fr)_minmax(0,4fr)_minmax(0,2fr)_minmax(0,2fr)_4rem_5rem_2.5rem]'

/** Lines grow as text areas so nothing is hidden; a pasted line break is kept as a space. */
export function oneLine(v: string): string {
  return v.replace(/\r?\n/g, ' ')
}

/** A field of a medication line. Its name is visible on a phone; on wider screens the head row shows it. */
export function LineField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted md:sr-only">{label}</span>
      {children}
    </label>
  )
}
