import type { LucideIcon } from 'lucide-react'
import type { ButtonProps } from 'react-aria-components'
import { Button } from '@/ui/common/primitives'

/**
 * Quiet row action: label on the line baseline; icon centred on the label. `danger` is alert ink;
 * confirmation stays with the caller. Group actions with `whitespace-nowrap` so names wrap instead.
 */
export function RowAction({
  icon: Icon,
  label,
  danger = false,
  ...props
}: Omit<ButtonProps, 'children' | 'className'> & {
  icon: LucideIcon
  label: string
  danger?: boolean
}) {
  return (
    <Button variant="quiet" {...props}>
      <span className={`inline-flex items-baseline gap-2 ${danger ? 'text-alert' : ''}`}>
        <Icon size={16} className="shrink-0 self-center" aria-hidden />
        {label}
      </span>
    </Button>
  )
}

/** Register status: icon + word on the baseline; `className` only echoes the word's tone. */
export function RowStatus({
  icon: Icon,
  label,
  className = '',
}: {
  icon: LucideIcon
  label: string
  className?: string
}) {
  return (
    <span className={`inline-flex items-baseline gap-1 ${className}`}>
      <Icon size={16} className="shrink-0 self-center" aria-hidden />
      {label}
    </span>
  )
}
