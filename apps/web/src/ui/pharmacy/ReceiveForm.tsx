import { useState, type FormEvent } from 'react'
import { Button, DateField, Field, NumberInput } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { WriteContext } from '@/repo/repository'
import type { StockItem } from '@kenelafia/domain/entities'
import { receiveStock } from '@/repo/pharmacy'

/** Inbound replenishment into a lot: quantity + batch number + expiry. */
export function ReceiveForm({
  item,
  rt,
  ctx,
  onCancel,
  onReceived,
}: {
  item: StockItem
  rt: ModuleScreenProps['rt']
  ctx: WriteContext
  onCancel: () => void
  onReceived: () => void
}) {
  const [qty, setQty] = useState(Number.NaN)
  const [missing, setMissing] = useState(false)
  const [batch, setBatch] = useState('')
  const [expiry, setExpiry] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (Number.isNaN(qty)) {
      setMissing(true)
      return
    }
    setBusy(true)
    try {
      await receiveStock(rt.db, rt.repos, item.id, qty, ctx, {
        batchNumber: batch.trim() || undefined,
        expiryDate: expiry.trim() || undefined,
      })
      onReceived()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 pt-2">
      <p className="text-sm font-semibold break-words text-ink">
        {fmt(S.pharmacy.receiveInto, { name: item.label })}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <NumberInput
          label={S.pharmacy.receiveQty}
          minValue={1}
          value={qty}
          onChange={setQty}
          errorMessage={missing && Number.isNaN(qty) ? S.common.required : undefined}
        />
        <Field
          label={S.pharmacy.batchNumber}
          value={batch}
          onChange={setBatch}
          placeholder={S.pharmacy.batchPlaceholder}
        />
        <DateField label={S.pharmacy.expiryDate} value={expiry} onChange={setExpiry} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isDisabled={busy}>
          {busy ? S.common.loading : S.pharmacy.receive}
        </Button>
        <Button variant="quiet" onPress={onCancel}>
          {S.common.close}
        </Button>
      </div>
    </form>
  )
}
