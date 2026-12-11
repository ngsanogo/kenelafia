import type { ReactNode } from 'react'
import { AlertOctagon, AlertTriangle } from 'lucide-react'
import { FieldError } from 'react-aria-components'
import { S } from '@/i18n'

/** Flagged value: word under the field; tone only repeats the word (never colour alone). */
export interface FieldFlag {
  tone: 'alert' | 'warn'
  word: string
}

/** Visible required marker: a decorative `*`, and the word for a screen reader. */
export function RequiredMark() {
  return (
    <>
      <span aria-hidden="true" className="text-alert">
        {' '}
        *
      </span>
      <span className="sr-only"> {S.common.required}</span>
    </>
  )
}

/** An icon and the sentence that says what to do, under a control that is not a React Aria field. */
export function ErrorLine({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="flex items-start gap-1 text-sm text-alert">
      <span className="flex h-5 shrink-0 items-center">
        <AlertTriangle size={16} aria-hidden />
      </span>
      <span>{children}</span>
    </p>
  )
}

/** The same line for a React Aria field, which links it to the control and shows it when invalid. */
export function FieldErrorLine({ children }: { children?: ReactNode }) {
  return (
    <FieldError className="flex items-start gap-1 text-sm text-alert">
      <span className="flex h-5 shrink-0 items-center">
        <AlertTriangle size={16} aria-hidden />
      </span>
      <span>{children}</span>
    </FieldError>
  )
}

export function FlagLine({ id, flag }: { id: string; flag: FieldFlag }) {
  const Icon = flag.tone === 'alert' ? AlertOctagon : AlertTriangle
  return (
    <p
      id={id}
      className={`flex items-center gap-1 text-sm font-semibold ${
        flag.tone === 'alert' ? 'text-alert' : 'text-warn'
      }`}
    >
      <Icon size={16} aria-hidden />
      {flag.word}
    </p>
  )
}
