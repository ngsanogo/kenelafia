import { useState } from 'react'
import { Button, ModalShell } from '@/ui/common/primitives'
import { ToastView, useNotify, type ToastTone } from '@/ui/common/Toast'
import { S } from '@/i18n'

export function DialogSpecimen() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div>
        <Button onPress={() => setOpen(true)}>{S.designGallery.openModal}</Button>
      </div>
      {open ? (
        <ModalShell
          title={S.designGallery.modalTitle}
          description={S.designGallery.modalBody}
          onClose={() => setOpen(false)}
          size="sm"
        >
          <div className="flex justify-end gap-2">
            <Button onPress={() => setOpen(false)}>{S.common.cancel}</Button>
            <Button variant="primary" onPress={() => setOpen(false)}>
              {S.common.confirm}
            </Button>
          </div>
        </ModalShell>
      ) : null}
    </>
  )
}

const TOAST_SAMPLES: readonly { tone: ToastTone; message: () => string }[] = [
  { tone: 'info', message: () => S.designGallery.toastInfo },
  { tone: 'success', message: () => S.designGallery.toastSaved },
  { tone: 'error', message: () => S.designGallery.toastError },
]

export function ToastSpecimen() {
  const notify = useNotify()
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button
          onPress={() =>
            notify({
              message: S.designGallery.toastSaved,
              tone: 'success',
              action: {
                label: S.designGallery.toastUndo,
                onPress: () => notify({ message: S.designGallery.toastUndone }),
              },
            })
          }
        >
          {S.designGallery.toastTrigger}
        </Button>
      </div>
      {/* Frozen copies: a live region that announced on page load would be noise. */}
      <div inert className="flex flex-col gap-2">
        {TOAST_SAMPLES.map(({ tone, message }) => (
          <ToastView key={tone} toast={{ tone, message: message() }} onDismiss={() => undefined} />
        ))}
        <ToastView
          toast={{
            tone: 'success',
            message: S.designGallery.toastSaved,
            action: { label: S.designGallery.toastUndo, onPress: () => undefined },
          }}
          onDismiss={() => undefined}
        />
      </div>
    </div>
  )
}
