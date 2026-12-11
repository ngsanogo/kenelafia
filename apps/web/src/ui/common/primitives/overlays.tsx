import { useId, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { S } from '@/i18n'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { IconButton } from './buttons'

const OVERLAY_CLASS =
  'fixed inset-0 z-overlay bg-scrim transition-opacity entering:opacity-0 exiting:opacity-0'

/** Centered modal — focus trap + backdrop via React Aria (SSOT overlays). */
export function ModalShell({
  onClose,
  title,
  description,
  children,
  className = '',
  size = 'md',
}: {
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  className?: string
  size?: 'sm' | 'md' | 'lg'
}) {
  const titleId = useId()
  const descId = useId()
  const sizeClass = size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-md'

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      isDismissable
      className={`${OVERLAY_CLASS} flex items-center justify-center p-4`}
    >
      <Modal
        className={`w-full outline-none transition-transform entering:scale-95 exiting:scale-95 ${sizeClass}`}
      >
        <Dialog
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          className={`max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-lg bg-surface shadow-overlay outline-none ${className}`}
        >
          <header className="flex items-start justify-between gap-3 px-6 pt-6">
            <div className="min-w-0">
              <Heading slot="title" id={titleId} className="text-lg font-semibold text-ink">
                {title}
              </Heading>
              {description ? (
                <p id={descId} className="mt-1 text-sm text-muted">
                  {description}
                </p>
              ) : null}
            </div>
            <IconButton label={S.common.close} onPress={onClose} className="-mt-2 -mr-2">
              <X size={18} aria-hidden />
            </IconButton>
          </header>
          <div className="px-6 pt-4 pb-6">{children}</div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}

/** Right slide-over panel — appointment detail, side drawers. */
export function Sheet({
  onClose,
  title,
  subtitle,
  children,
  className = '',
}: {
  onClose: () => void
  title: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  className?: string
}) {
  const titleId = useId()

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      isDismissable
      className={`${OVERLAY_CLASS} flex justify-end`}
    >
      <Modal className="h-full w-full max-w-md outline-none transition-transform entering:translate-x-8 exiting:translate-x-8">
        <Dialog
          aria-labelledby={titleId}
          className={`flex h-full flex-col bg-surface shadow-overlay outline-none ${className}`}
        >
          <header className="flex items-start justify-between gap-3 px-6 pt-6 pb-2">
            <div className="min-w-0">
              <Heading slot="title" id={titleId} className="text-lg font-semibold break-words text-ink">
                {title}
              </Heading>
              {subtitle ? <p className="text-sm text-muted">{subtitle}</p> : null}
            </div>
            <IconButton label={S.common.close} onPress={onClose} className="-mt-2 -mr-2">
              <X size={18} aria-hidden />
            </IconButton>
          </header>
          <div className="flex-1 overflow-y-auto px-6 pb-6">{children}</div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}

/** Fixed bottom banner — PWA install, update prompts. */
export function BottomBanner({
  children,
  className = '',
  role = 'status',
  'aria-label': ariaLabel,
}: {
  children: ReactNode
  className?: string
  role?: 'status' | 'dialog'
  'aria-label'?: string
}) {
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={`fixed inset-x-0 bottom-0 z-banner mx-auto mb-4 flex max-w-md flex-col gap-2 rounded-lg bg-surface px-4 py-3 shadow-overlay ${className}`}
    >
      {children}
    </div>
  )
}
