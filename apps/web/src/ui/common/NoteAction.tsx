import type { ReactNode } from 'react'

/**
 * A note's sentence with the action that answers it (retry, confirm, dismiss) at the end of the
 * line. The action is written as an ink link, so the note stays a calm line of text instead of a
 * box with a button in it.
 */
export function NoteLine({ children, action }: { children: ReactNode; action: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <p className="min-w-0">{children}</p>
      {action}
    </div>
  )
}

export function NoteAction({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="inline-flex min-h-5 shrink-0 items-center gap-1 font-semibold text-ink underline underline-offset-2 transition-colors hover:text-muted"
    >
      {children}
    </button>
  )
}
