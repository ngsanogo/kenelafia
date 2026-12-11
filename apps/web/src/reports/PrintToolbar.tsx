import { Printer, X } from 'lucide-react'
import { S } from '@/i18n'
import { Button } from '@/ui/common/primitives'

/**
 * On-screen print/close bar (`no-print`). Sticky with negative offsets cancelling the parent's
 * `p-6 sm:p-10` so it runs edge-to-edge while the sheet scrolls under it.
 */
export function PrintToolbar({ onPrint, onClose }: { onPrint: () => void; onClose: () => void }) {
  return (
    <div className="no-print sticky -top-6 z-10 -mx-6 -mt-6 mb-6 flex items-center justify-end gap-2 border-b border-line bg-page px-6 py-3 sm:-top-10 sm:-mx-10 sm:-mt-10 sm:px-10">
      <Button variant="quiet" onPress={onClose}>
        <X size={16} aria-hidden /> {S.documents.close}
      </Button>
      <Button variant="primary" onPress={onPrint}>
        <Printer size={16} aria-hidden /> {S.documents.print}
      </Button>
    </div>
  )
}
