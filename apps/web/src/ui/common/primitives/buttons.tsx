import { type ReactNode } from 'react'
import { LoaderCircle, Upload } from 'lucide-react'
import {
  Button as RACButton,
  FileTrigger,
  type ButtonProps as RACButtonProps,
} from 'react-aria-components'

/**
 * Buttons. `primary` is the one accent of a screen; `secondary` (the default) is a filled well;
 * `quiet` is text only, for the third rank; `danger` confirms an irreversible act.
 * `isPending` keeps the button in place, announces the wait and refuses a second press.
 */
type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger'

const BUTTON_STYLES: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover pressed:bg-accent-hover',
  secondary: 'bg-fill text-ink hover:bg-fill-strong pressed:bg-fill-strong',
  quiet: 'bg-transparent text-ink hover:bg-fill pressed:bg-fill-strong',
  danger: 'bg-alert text-page hover:opacity-90 pressed:opacity-90',
}

const BUTTON_SIZES = {
  md: 'min-h-11 px-4 text-sm',
  lg: 'min-h-12 px-6 text-base',
} as const

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  isPending,
  children,
  ...props
}: Omit<RACButtonProps, 'className'> & {
  variant?: ButtonVariant
  size?: keyof typeof BUTTON_SIZES
  className?: string
}) {
  return (
    <RACButton
      {...props}
      isPending={isPending}
      className={`inline-flex items-center gap-2 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 pending:cursor-wait ${
        // A caller that lays out the content itself (`justify-between`, `justify-start`) wins.
        className.includes('justify-') ? '' : 'justify-center'
      } ${BUTTON_SIZES[size]} ${variantClasses(variant, className)} ${className}`}
    >
      {(renderProps) => (
        <>
          {isPending ? <Spinner /> : null}
          {typeof children === 'function' ? children(renderProps) : children}
        </>
      )}
    </RACButton>
  )
}

/**
 * A caller's text colour (`text-alert` on a quiet "cancel") replaces the variant's own: two colour
 * utilities on one element resolve by stylesheet order, not by the order they are written in.
 */
function variantClasses(variant: ButtonVariant, className: string): string {
  const own = BUTTON_STYLES[variant]
  if (!/(?:^|\s)text-(?:alert|warn|ok|ink|muted|page|on-accent)(?:\s|$)/.test(className)) return own
  return own.replace(/(?:^|\s)text-(?:alert|warn|ok|ink|muted|page|on-accent)(?=\s|$)/g, '')
}

/** The wait, drawn once: a turning ring in the current text colour. Hidden from screen readers. */
export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle size={size} aria-hidden className="shrink-0 animate-spin" />
}

/**
 * Opens the workstation's files and hands over the one picked. The browser's own file field is never
 * shown: its words ("Choose file", "No file chosen") are in the browser's language, not the screen's.
 * The same file can be picked twice in a row.
 */
export function FileButton({
  accept,
  onPick,
  children,
  ...button
}: {
  /** MIME types or extensions the picker offers. A hint only: whoever receives the file checks it. */
  accept: Iterable<string>
  onPick: (file: File) => void
  children: ReactNode
  isDisabled?: boolean
  isPending?: boolean
}) {
  return (
    <FileTrigger
      acceptedFileTypes={[...accept]}
      onSelect={(files) => {
        const file = files?.[0]
        if (file) onPick(file)
      }}
    >
      <Button {...button}>
        <Upload size={16} aria-hidden />
        {children}
      </Button>
    </FileTrigger>
  )
}

/** Icon-only control (close buttons, toolbar actions). The label is its accessible name. */
export function IconButton({
  label,
  className = '',
  children,
  ...props
}: RACButtonProps & { label: string; children: ReactNode }) {
  return (
    <RACButton
      {...props}
      aria-label={label}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-fill hover:text-ink disabled:opacity-50 ${className}`}
    >
      {children}
    </RACButton>
  )
}

/**
 * A keyboard key, written the way the shortcut hints show it. Inside a button it is `decorative`:
 * the button names the shortcut with `aria-keyshortcuts`, and the key stays out of its name.
 */
export function Kbd({ children, decorative = false }: { children: ReactNode; decorative?: boolean }) {
  return (
    // A shortcut means nothing on a touch screen: the hint stays off there.
    <kbd
      aria-hidden={decorative || undefined}
      className="inline-block min-w-5 rounded-sm bg-fill px-1 text-center text-xs text-muted tabular-nums pointer-coarse:hidden"
    >
      {children}
    </kbd>
  )
}
