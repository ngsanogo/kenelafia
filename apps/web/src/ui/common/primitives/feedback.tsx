import { type ReactNode } from 'react'

/** Semantic feedback banner — SSOT for warn/error/info/success surfaces. The icon carries the tone. */
export type AlertTone = 'warn' | 'error' | 'info' | 'success'

const ALERT_TONES: Record<AlertTone, string> = {
  warn: 'bg-warn-soft text-ink',
  error: 'bg-alert-soft text-alert',
  info: 'bg-fill text-ink',
  success: 'bg-ok-soft text-ink',
}

export function Alert({
  tone = 'warn',
  children,
  className = '',
  icon,
  role = 'status',
}: {
  tone?: AlertTone
  children: ReactNode
  className?: string
  icon?: ReactNode
  role?: 'status' | 'alert' | 'none'
}) {
  return (
    <div
      role={role === 'none' ? undefined : role}
      className={`flex items-start gap-2 rounded-md px-4 py-3 text-sm ${ALERT_TONES[tone]} ${className}`}
    >
      {icon ? <span className="flex h-5 shrink-0 items-center">{icon}</span> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** Compact status mark — drafts, sync state, counts. Its words carry the meaning; the tone helps. */
export type BadgeTone = 'default' | 'primary' | 'warn' | 'error' | 'success'

const BADGE_TONES: Record<BadgeTone, string> = {
  default: 'bg-fill text-muted',
  primary: 'bg-fill text-ink',
  warn: 'bg-warn-soft text-ink',
  error: 'bg-alert-soft text-alert',
  success: 'bg-ok-soft text-ink',
}

export function Badge({
  children,
  tone = 'default',
  className = '',
  title,
}: {
  children: ReactNode
  tone?: BadgeTone
  className?: string
  title?: string
}) {
  return (
    <span
      title={title}
      className={`inline-flex min-h-6 items-center gap-1 rounded-sm px-2 text-xs font-medium ${BADGE_TONES[tone]} ${className}`}
    >
      {children}
    </span>
  )
}

/** Icon mark for auth and dialog headers: a quiet well, never a coloured tile. */
export function IconCircle({
  children,
  tone = 'primary',
  shape = 'circle',
  className = '',
}: {
  children: ReactNode
  tone?: 'primary' | 'warn'
  shape?: 'circle' | 'square'
  className?: string
}) {
  const toneClass = tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-fill text-ink'
  const shapeClass = shape === 'square' ? 'size-11 rounded-md' : 'size-12 rounded-full'
  return (
    <span className={`grid place-items-center ${shapeClass} ${toneClass} ${className}`} aria-hidden>
      {children}
    </span>
  )
}

/**
 * Nothing here yet. A title that says what is missing, a hint that says what to do, and the
 * action that does it — an empty screen is an invitation, not a dead end.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className = '',
}: {
  icon?: ReactNode
  title: string
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={`flex flex-col items-center gap-3 px-6 py-12 text-center ${className}`}>
      {icon ? (
        <span className="text-muted" aria-hidden>
          {icon}
        </span>
      ) : null}
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-base font-semibold text-ink">{title}</p>
        {description ? <p className="text-sm text-muted">{description}</p> : null}
      </div>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}
