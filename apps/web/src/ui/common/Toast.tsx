import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CircleCheck, X } from 'lucide-react'
import { S } from '@/i18n'

/**
 * Notifications: one short sentence that says what just happened, at the foot of the screen.
 *
 * Rules:
 * - No health data, ever: say "Appointment saved", never a name, a diagnosis or a dose. A
 *   notification can be read over a shoulder and outlives the screen it came from.
 * - When the act can be taken back, offer it (`action`, e.g. "Undo"); the toast then stays
 *   until it is used or dismissed, never vanishing under the hand that reaches for it.
 * - An error toast says what to do next, like every error message.
 *
 * The region is a polite live region, so a screen reader hears the sentence without losing its
 * place.
 */
export type ToastTone = 'info' | 'success' | 'error'

export interface ToastInput {
  message: string
  tone?: ToastTone
  action?: { label: string; onPress: () => void }
}

interface ToastItem extends ToastInput {
  id: number
}

const NotifyContext = createContext<((toast: ToastInput) => void) | null>(null)

/** Lifetime of a toast that offers nothing to press. */
const TOAST_MS = 6000

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), [])

  const notify = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++
      // Three at most: an older sentence gives way to the newer one.
      setItems((all) => [...all.slice(-2), { ...toast, id }])
      if (!toast.action) setTimeout(() => dismiss(id), TOAST_MS)
    },
    [dismiss],
  )

  const value = useMemo(() => notify, [notify])

  return (
    <NotifyContext.Provider value={value}>
      {children}
      <section
        aria-label={S.common.notifications}
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-toast flex flex-col items-center gap-2 p-4"
      >
        {items.map((t) => (
          <ToastView key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </section>
    </NotifyContext.Provider>
  )
}

export function ToastView({ toast, onDismiss }: { toast: ToastInput; onDismiss: () => void }) {
  const Icon = toast.tone === 'error' ? AlertTriangle : toast.tone === 'success' ? CircleCheck : null
  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-md bg-ink py-2 pr-2 pl-4 text-sm text-page shadow-overlay"
    >
      {Icon ? <Icon size={16} aria-hidden className="shrink-0" /> : null}
      <p className="min-w-0 flex-1">{toast.message}</p>
      {toast.action ? (
        <button
          type="button"
          onClick={() => {
            toast.action?.onPress()
            onDismiss()
          }}
          className="min-h-8 shrink-0 rounded-sm px-2 font-semibold underline underline-offset-2 hover:bg-page/10"
        >
          {toast.action.label}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onDismiss}
        aria-label={S.common.dismiss}
        className="grid size-8 shrink-0 place-items-center rounded-sm hover:bg-page/10"
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  )
}

/** `notify({ message })` from anywhere under the provider. Outside it, a no-op: tests stay simple. */
export function useNotify(): (toast: ToastInput) => void {
  return useContext(NotifyContext) ?? noop
}

function noop() {}
