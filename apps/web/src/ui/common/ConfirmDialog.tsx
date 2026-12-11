import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { Button, ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'

export interface ConfirmOptions {
  /** The question / consequence shown in the body. */
  message: ReactNode
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  /** Irreversible action → the confirm button is `danger`, and focus starts on cancel. */
  danger?: boolean
}

type Ask = (opts: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<Ask | null>(null)

/**
 * App-wide confirmation host. Replaces `window.confirm` with a styled, focus-trapped, theme-aware
 * dialog reached through a promise: mounted once near the root, consumed anywhere via {@link useConfirm}.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<ConfirmOptions | null>(null)
  const resolveRef = useRef<((ok: boolean) => void) | null>(null)

  const ask = useCallback<Ask>(
    (opts) =>
      new Promise<boolean>((resolve) => {
        resolveRef.current = resolve
        setPending(opts)
      }),
    [],
  )

  const settle = useCallback((ok: boolean) => {
    const resolve = resolveRef.current
    resolveRef.current = null
    setPending(null)
    resolve?.(ok)
  }, [])

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {pending ? (
        <ModalShell
          onClose={() => settle(false)}
          title={pending.title ?? S.common.confirmTitle}
          size="sm"
        >
          <div className="flex flex-col gap-4">
            <div className="text-sm text-ink">{pending.message}</div>
            {/* An irreversible act starts on "cancel": Enter alone must never destroy. */}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                onPress={() => settle(false)}
                autoFocus={pending.danger === true}
              >
                {pending.cancelLabel ?? S.common.cancel}
              </Button>
              <Button
                variant={pending.danger ? 'danger' : 'primary'}
                onPress={() => settle(true)}
                autoFocus={!pending.danger}
              >
                {pending.confirmLabel ?? S.common.confirm}
              </Button>
            </div>
          </div>
        </ModalShell>
      ) : null}
    </ConfirmContext.Provider>
  )
}

/**
 * Promise-based confirmation. Usage: `if (!(await confirm({ message, danger: true }))) return`.
 *
 * In the app the {@link ConfirmProvider} (mounted at the root) renders the styled dialog. Outside a
 * provider — chiefly unit tests that mount one screen in isolation — it degrades to `window.confirm`,
 * so those tests keep the exact behaviour they had before the provider existed (including any
 * `window.confirm` mock) instead of crashing on a missing context.
 */
export function useConfirm(): Ask {
  return useContext(ConfirmContext) ?? nativeConfirmFallback
}

const nativeConfirmFallback: Ask = (opts) =>
  Promise.resolve(
    typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm(typeof opts.message === 'string' ? opts.message : S.common.confirmTitle)
      : true,
  )
