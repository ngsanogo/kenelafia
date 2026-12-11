import type { ReactNode } from 'react'
import { CircleCheck, type LucideIcon } from 'lucide-react'

export type StatusTone = 'ink' | 'muted' | 'ok' | 'warn' | 'alert'

const TONE: Record<StatusTone, string> = {
  ink: 'font-medium text-ink',
  muted: 'text-muted',
  ok: 'text-ok',
  warn: 'font-medium text-warn',
  alert: 'font-semibold text-alert',
}

/** Status as icon + word (never colour alone); tone only echoes the word. */
export function StatusMark({
  icon: Icon,
  tone = 'ink',
  children,
}: {
  icon: LucideIcon
  tone?: StatusTone
  children: ReactNode
}) {
  // Word sets the baseline so the mark lines up with neighbouring cells; icon is centred on it.
  return (
    <span className={`inline-flex items-baseline gap-1 ${TONE[tone]}`}>
      <Icon size={14} aria-hidden className="shrink-0 self-center" />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  )
}

export function DoneNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm text-ink">
      <CircleCheck size={16} aria-hidden className="shrink-0 text-ok" />
      {children}
    </p>
  )
}

/** Negative margin so the 40 px hit target does not thicken a register row. */
export const ROW_ACTION_CLASS = '-my-2 whitespace-nowrap'

/**
 * Inline-flex so a wrapping name keeps the first baseline; a plain button would align neighbours
 * on its last line.
 */
export const LINK_CLASS =
  'inline-flex rounded-sm text-left text-ink underline underline-offset-2 transition-colors hover:decoration-2'
