import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'

/** Icon + word in a cell; word sets baseline so it lines up with plain text. */
export function StatusMark({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex gap-1 whitespace-nowrap">
      <span className="flex shrink-0 self-center" aria-hidden>
        {icon}
      </span>
      <span className="self-baseline">{children}</span>
    </span>
  )
}

export function DisclosureMark({ open }: { open: boolean }) {
  return (
    <ChevronDown
      size={16}
      aria-hidden
      className={`shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
    />
  )
}

/** Confirm + cancel stacked so a pending confirm widens the actions column by one control. */
export function ConfirmPair({ children, onCancel }: { children: ReactNode; onCancel: () => void }) {
  return (
    <span className="inline-flex flex-col items-end gap-1 whitespace-nowrap">
      {children}
      <Button variant="quiet" onPress={onCancel}>
        {S.common.cancel}
      </Button>
    </span>
  )
}
