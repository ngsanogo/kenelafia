import { useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button, NumberInput, SelectField } from '@/ui/common/primitives'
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
  // Only an item that carries the prescribed label is proposed. Any other would be a medicine nobody
  // chose, one click away from being handed over: the pharmacist picks it.
  const [stockItemId, setStockItemId] = useState(
    () => pickStockItemIdForMedicationLabel(formatMedicationLabel(line), stockItems) ?? '',
  )
  const [qty, setQty] = useState(rem || 1)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!stockItemId) return
    if (Number.isNaN(qty)) {
      setMissing(true)
      return
    }
    setBusy(true)
    try {
      await dispensePrescriptionLine(
        rt.db,
        rt.repos,
        { prescriptionId: rx.id, lineIndex, stockItemId, quantity: qty },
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
          <NumberInput
            label={S.pharmacy.dispenseQty}
            minValue={1}
            value={qty}
            onChange={setQty}
            errorMessage={missing && Number.isNaN(qty) ? S.common.required : undefined}
          />
          <Button type="submit" isDisabled={busy || !stockItemId}>
            {busy ? S.common.loading : S.pharmacy.dispenseFromRx}
          </Button>
        </form>
      )}
    </li>
  )
}
