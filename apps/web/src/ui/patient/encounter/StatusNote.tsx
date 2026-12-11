import type { ReactNode } from 'react'
import { AlertOctagon, AlertTriangle, Info } from 'lucide-react'

/** Severity of one finding; the note well uses the worst line. */
export type NoteLevel = 'alert' | 'warn' | 'info'

export interface NoteLine {
  key: string
  level: NoteLevel
  text: ReactNode
  detail?: ReactNode
  /** Optional icon override (e.g. calendar for a reminder). */
  icon?: ReactNode
}

const NOTE_TONE: Record<NoteLevel, string> = {
  alert: 'bg-alert-soft',
  warn: 'bg-warn-soft',
  info: 'bg-fill',
}

const ICON_TONE: Record<NoteLevel, string> = {
  alert: 'text-alert',
  warn: 'text-warn',
  info: 'text-muted',
}

const LEVEL_ICON = { alert: AlertOctagon, warn: AlertTriangle, info: Info }

/**
 * One well for a group of visit findings: soft alert/warn only when a line warrants it; each line
 * keeps its own icon so level is not colour-only.
 */
export function StatusNote({
  label,
  title,
  lines,
}: {
  /** Accessible name when there is no visible title. */
  label?: string
  title?: string
  lines: readonly NoteLine[]
}) {
  if (lines.length === 0) return null
  const worst: NoteLevel = lines.some((l) => l.level === 'alert')
    ? 'alert'
    : lines.some((l) => l.level === 'warn')
      ? 'warn'
      : 'info'
  return (
    <section
      role="status"
      aria-label={title ? undefined : label}
      className={`rounded-md px-4 py-3 text-sm text-ink ${NOTE_TONE[worst]}`}
    >
      {title ? <h3 className="mb-2 font-semibold">{title}</h3> : null}
      <ul className="flex flex-col gap-2">
        {lines.map((line) => {
          const Icon = LEVEL_ICON[line.level]
          return (
            <li key={line.key} className="flex items-start gap-2">
              <span className={`flex h-5 shrink-0 items-center ${ICON_TONE[line.level]}`}>
                {line.icon ?? <Icon size={16} aria-hidden />}
              </span>
              <div className="min-w-0 break-words">
                <p className={line.level === 'alert' ? 'font-semibold text-alert' : ''}>{line.text}</p>
                {line.detail ? <p className="text-xs text-muted">{line.detail}</p> : null}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
