import { AlertTriangle } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'

/**
 * The confirmation of an act on one person, written under that person's row: what will happen,
 * the act itself (danger) and the way out. It spans the row so the sentence wraps, never cut.
 */
export function ConfirmRow({
  columns,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  columns: number
  message: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <tr>
      <td colSpan={columns} className="rounded-md bg-alert-soft px-4 py-3">
        <p className="flex items-start gap-2 text-sm text-alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          {message}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="danger" onPress={onConfirm}>
            {confirmLabel}
          </Button>
          <Button variant="quiet" onPress={onCancel}>
            {S.common.cancel}
          </Button>
        </div>
      </td>
    </tr>
  )
}
