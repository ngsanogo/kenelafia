import { useMemo, useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button, Field, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { WriteContext } from '@/repo/repository'
import type { Prescription, StockItem } from '@kenelafia/domain/entities'
import { ExpiredStockError, InsufficientStockError } from '@/repo/pharmacy'
import {
  dispensePrescriptionLine,
  OverDispenseError,
  PrescriptionSupersededError,
} from '@/repo/prescriptionDispensing'
import { PrescriptionSealBrokenError } from '@/repo/prescriptions'
import { formatMedicationLabel, remainingQuantity } from '@kenelafia/domain/prescription'
import { pickStockItemIdForMedicationLabel } from '@kenelafia/domain/pharmacy'

export function DispenseLineForm({
  rx,
  lineIndex,
  line,
  stockOptions,
  stockItems,
  rt,
  ctx,
  onDone,
  onError,
}: {
  rx: Prescription
  lineIndex: number
  line: Prescription['lines'][number]
  stockOptions: { key: string; label: string }[]
  stockItems: readonly Pick<StockItem, 'id' | 'label'>[]
  rt: ModuleScreenProps['rt']
  ctx: WriteContext
  onDone: () => void
  onError: (msg: string) => void
}) {
  const rem = remainingQuantity(line)
  const defaultStockId = useMemo(() => {
    const matched = pickStockItemIdForMedicationLabel(formatMedicationLabel(line), stockItems)
    if (matched && stockOptions.some((o) => o.key === matched)) return matched
    return stockOptions[0]?.key ?? ''
  }, [line, stockItems, stockOptions])
  const [stockItemId, setStockItemId] = useState(defaultStockId)
  const [qty, setQty] = useState(rem != null ? String(rem) : '1')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!stockItemId) return
    const n = Math.trunc(Number(qty))
    if (!Number.isFinite(n) || n <= 0) return
    setBusy(true)
    try {
      await dispensePrescriptionLine(
        rt.db,
        rt.repos,
        { prescriptionId: rx.id, lineIndex, stockItemId, quantity: n },
        ctx,
      )
      onDone()
    } catch (err) {
      if (err instanceof InsufficientStockError) onError(S.pharmacy.insufficient)
      else if (err instanceof ExpiredStockError) onError(S.pharmacy.expiredRefused)
      else if (err instanceof OverDispenseError) onError(S.pharmacy.overDispense)
      else if (err instanceof PrescriptionSealBrokenError) onError(S.pharmacy.sealBrokenNoDispense)
      else if (err instanceof PrescriptionSupersededError) onError(S.pharmacy.supersededNoDispense)
      else onError(S.settings.usersError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="grid items-end gap-x-3 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_20rem_6rem_auto]">
      <div className="min-w-0 self-center">
        <p className="text-sm font-semibold break-words text-ink">{formatMedicationLabel(line)}</p>
        <p className="text-sm break-words text-ink">{line.dosage}</p>
        {typeof line.quantity === 'number' ? (
          <p className="text-sm text-muted tabular-nums">
            {S.pharmacy.prescribedQty} {line.quantity}
            {line.dispensedQuantity != null ? (
              <>
                {' '}
                · {S.pharmacy.dispensedQty} {line.dispensedQuantity}
              </>
            ) : null}
            {rem != null ? (
              <>
                {' '}
                · {S.pharmacy.remainingQty} {rem}
              </>
            ) : null}
          </p>
        ) : null}
      </div>
      {stockOptions.length === 0 ? (
        <p className="flex items-center gap-1 text-sm text-warn md:col-span-3">
          <AlertTriangle size={16} className="shrink-0" aria-hidden /> {S.pharmacy.empty}
        </p>
      ) : (
        // `contents`: the form's fields sit in the line's own grid, so the columns align line to line.
        <form onSubmit={(e) => void submit(e)} className="contents">
          <SelectField
            label={S.pharmacy.stockItem}
            options={stockOptions}
            selectedKey={stockItemId}
            onChange={setStockItemId}
          />
          <Field label={S.pharmacy.dispenseQty} inputMode="numeric" value={qty} onChange={setQty} />
          <Button type="submit" isDisabled={busy || !stockItemId}>
            {busy ? S.common.loading : S.pharmacy.dispenseFromRx}
          </Button>
        </form>
      )}
    </li>
  )
}
