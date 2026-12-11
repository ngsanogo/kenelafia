import { useMemo, useState } from 'react'
import { Button, ModalShell, NumberInput } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { StockItem } from '@kenelafia/domain/entities'
import { fefoDispensePreview, UNSPECIFIED_BATCH, type StockBatchView } from '@kenelafia/domain/pharmacy'

/** Quantity prompt for a manual stock dispense — shows the FEFO lot plan before confirming. */
export function DispenseModal({
  item,
  batches,
  todayIso,
  onClose,
  onConfirm,
}: {
  item: StockItem
  batches: readonly StockBatchView[]
  todayIso: string
  onClose: () => void
  onConfirm: (qty: number) => void
}) {
  const [qty, setQty] = useState<number>(Number.NaN)
  const valid = Number.isFinite(qty) && qty > 0
  const truncated = valid ? Math.trunc(qty) : 0

  const fefoPreview = useMemo(() => {
    if (!valid) return null
    return fefoDispensePreview(batches, item.quantityOnHand, truncated, todayIso)
  }, [batches, item.quantityOnHand, todayIso, truncated, valid])

  return (
    <ModalShell onClose={onClose} title={S.pharmacy.dispense} description={item.label} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (valid && fefoPreview?.kind === 'plan') onConfirm(truncated)
        }}
        className="flex flex-col gap-4"
      >
        <NumberInput
          label={S.pharmacy.dispenseQty}
          value={qty}
          onChange={setQty}
          minValue={1}
          step={1}
          autoFocus
        />
        {fefoPreview?.kind === 'plan' ? (
          <div className="rounded-md border border-line bg-surface px-3 py-2 text-sm">
            <p className="font-semibold text-ink">{S.pharmacy.fefoPreviewTitle}</p>
            <ul className="mt-1 list-inside list-disc text-muted">
              {fefoPreview.draws.map((draw) => (
                <li key={draw.batchNumber}>
                  {fmt(S.pharmacy.fefoPreviewLine, {
                    batch: draw.batchNumber === UNSPECIFIED_BATCH ? '—' : draw.batchNumber,
                    qty: draw.take,
                  })}
                </li>
              ))}
            </ul>
          </div>
        ) : fefoPreview?.kind === 'expiredBlocked' ? (
          <p className="text-sm text-alert">{S.pharmacy.fefoPreviewExpiredBlocked}</p>
        ) : fefoPreview?.kind === 'insufficient' ? (
          <p className="text-sm text-warn">{S.pharmacy.fefoPreviewInsufficient}</p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            {S.common.cancel}
          </Button>
          <Button type="submit" variant="primary" isDisabled={!valid || fefoPreview?.kind !== 'plan'}>
            {S.pharmacy.dispense}
          </Button>
        </div>
      </form>
    </ModalShell>
  )
}
