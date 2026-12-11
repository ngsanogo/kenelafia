import type { ReactNode } from 'react'
import { TD_CLASS } from '@/ui/common/primitives'

/**
 * A specimen frozen in one state: shown, but out of the tab order and of the accessibility tree,
 * so a keyboard or screen-reader user meets each control once (in the Rest column), not five times.
 */
export function Frozen({ children }: { children: ReactNode }) {
  return (
    <td className={TD_CLASS} inert>
      {children}
    </td>
  )
}

/** One specimen with the state it shows written above it. */
export function Specimen({
  caption,
  children,
  frozen = false,
  className = '',
}: {
  caption: string
  children: ReactNode
  frozen?: boolean
  className?: string
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-2 ${className}`}>
      <p className="text-xs text-muted">{caption}</p>
      <div inert={frozen}>{children}</div>
    </div>
  )
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-8">
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      {children}
    </section>
  )
}

export function Item({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h4 className="text-sm font-semibold text-ink">{title}</h4>
        {hint ? <p className="mt-1 text-sm text-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  )
}
