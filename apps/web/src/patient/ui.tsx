/**
 * Native controls on app tokens — no component library (weak-connection load).
 */
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react'
import { useId } from 'react'
import { P } from './strings'

// text-lg + semibold qualifies as large text (WCAG 1.4.3) so accent/on-accent clears AA.
const BUTTON =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-md px-5 text-center text-lg font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50'

export function PrimaryButton({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`${BUTTON} bg-accent text-on-accent hover:bg-accent-hover ${className}`}
    />
  )
}

export function SecondaryButton({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`${BUTTON} bg-fill text-ink hover:bg-fill-strong ${className}`}
    />
  )
}

const LINK_TONES = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover',
  secondary: 'bg-fill text-ink hover:bg-fill-strong',
  /** On tinted paper, where the fill of `secondary` cannot be seen. */
  outline: 'border border-edge bg-surface text-ink hover:bg-fill',
} as const

export function ButtonLink({
  tone,
  className = '',
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { tone: keyof typeof LINK_TONES; children: ReactNode }) {
  return (
    <a {...props} className={`${BUTTON} ${LINK_TONES[tone]} ${className}`}>
      {children}
    </a>
  )
}

export function QuietButton({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-medium text-ink underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
    />
  )
}

export function Choice({
  title,
  detail,
  aside,
  onClick,
}: {
  title: string
  detail?: string
  aside?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-14 w-full items-center justify-between gap-4 rounded-md border border-line bg-surface px-4 py-3 text-left transition-colors hover:border-edge hover:bg-fill"
    >
      <span className="flex min-w-0 flex-col">
        <span className="font-medium text-ink">{title}</span>
        {detail ? <span className="text-sm text-muted">{detail}</span> : null}
      </span>
      {aside ? <span className="shrink-0 text-sm text-muted">{aside}</span> : null}
    </button>
  )
}

export function TextInput({
  label,
  hint,
  error,
  required,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const described = [hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ')
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
        {required ? <span className="text-muted"> · {P.required}</span> : null}
      </label>
      <input
        id={id}
        {...input}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={described || undefined}
        className="min-h-12 rounded-md border border-edge bg-surface px-3 text-base text-ink aria-invalid:border-alert"
      />
      {hint ? (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-sm text-alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function Notice({ tone, children }: { tone: 'error' | 'info'; children: ReactNode }) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-md px-4 py-3 text-sm ${tone === 'error' ? 'bg-alert-soft text-alert' : 'bg-fill text-ink'}`}
    >
      {children}
    </p>
  )
}
