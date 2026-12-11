import { type ReactNode } from 'react'

/**
 * Section heading — one treatment for the "title + hint (+ action)" row of every panel.
 * Hierarchy comes from size and weight; an icon, when given, stays in the second ink.
 */
export function SectionHeading({
  icon,
  title,
  description,
  action,
  level = 'h2',
  size = 'md',
  className = '',
}: {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  level?: 'h2' | 'h3'
  size?: 'md' | 'lg'
  className?: string
}) {
  const titleClass = `flex items-center gap-2 font-semibold text-ink ${size === 'lg' ? 'text-lg' : 'text-base'}`
  const inner = (
    <>
      {icon ? (
        <span className="shrink-0 text-muted" aria-hidden>
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 break-words">{title}</span>
    </>
  )
  return (
    <div className={`flex flex-wrap items-start justify-between gap-3 ${className}`}>
      {/* The title takes the line, so a long description does not push the action below it. */}
      <div className="min-w-0 flex-1">
        {level === 'h3' ? (
          <h3 className={titleClass}>{inner}</h3>
        ) : (
          <h2 className={titleClass}>{inner}</h2>
        )}
        {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  )
}

/**
 * A section of a screen. Not a box: the Register has no cards. The heading and the space around
 * it carry the grouping; `title`/`icon`/`description`/`action` render a {@link SectionHeading}.
 */
export function Card({
  children,
  className = '',
  bodyClassName = '',
  title,
  icon,
  description,
  action,
}: {
  children?: ReactNode
  className?: string
  bodyClassName?: string
  title?: ReactNode
  icon?: ReactNode
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <section className={`py-2 ${className}`}>
      {title ? (
        <SectionHeading
          icon={icon}
          title={title}
          description={description}
          action={action}
          className="mb-4"
        />
      ) : null}
      {title || bodyClassName ? <div className={bodyClassName}>{children}</div> : children}
    </section>
  )
}

/**
 * A table of records: a real `<table>` so columns align and a screen reader reads headers with
 * every cell. Wide tables scroll inside a focusable region (WCAG 2.1.1) instead of the page.
 */
export function Table({
  caption,
  captionHidden = false,
  children,
  className = '',
}: {
  caption: string
  captionHidden?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    // `contain-inline-size`: a wide table scrolls inside its region instead of widening the page.
    <div
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable from the keyboard
      tabIndex={0}
      role="region"
      aria-label={caption}
      className={`overflow-x-auto contain-inline-size ${className}`}
    >
      <table className="w-full border-collapse text-sm">
        <caption className={captionHidden ? 'sr-only' : 'pb-2 text-left text-sm text-muted'}>
          {caption}
        </caption>
        {children}
      </table>
    </div>
  )
}

/** Header cell: the second ink, small, no rule but the one under the head row. */
export const TH_CLASS = 'border-b border-line px-3 pb-2 text-left text-xs font-normal text-muted'
/** Body cell: aligned on the text baseline; long values wrap. */
export const TD_CLASS = 'px-3 py-2 align-baseline break-words'
/** Body row: a well on hover and when selected (`aria-selected`). */
export const TR_CLASS = 'transition-colors hover:bg-fill aria-selected:bg-fill-strong'
