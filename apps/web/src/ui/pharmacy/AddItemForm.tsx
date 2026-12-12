import { useState, type FormEvent } from 'react'
import { Card, Button, DateField, Field, NumberInput } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { WriteContext } from '@/repo/repository'
import { createStockItem } from '@/repo/pharmacy'

export function AddItemForm({
  rt,
  ctx,
  onCancel,
  onAdded,
}: {
  rt: ModuleScreenProps['rt']
  ctx: WriteContext
  onCancel: () => void
  onAdded: (label: string) => void
}) {
  const [label, setLabel] = useState('')
  const [unit, setUnit] = useState(S.pharmacy.itemUnitDefault)
  const [qty, setQty] = useState(0)
  const [threshold, setThreshold] = useState(Number.NaN)
  const [expiry, setExpiry] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!label.trim()) return
    setBusy(true)
    try {
      await createStockItem(
        rt.db,
        rt.repos,
        {
          label,
          // The i18n default lives at the UI layer: if the user cleared the unit, fall
          // back to the localized default rather than storing an empty unit.
          unit: unit.trim() || S.pharmacy.itemUnitDefault,
          quantityOnHand: qty,
          reorderThreshold: Number.isNaN(threshold) ? undefined : threshold,
          expiryDate: expiry.trim() || undefined,
        },
        ctx,
      )
      onAdded(label.trim())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.pharmacy.addItem}>
      <form onSubmit={(e) => void submit(e)} className="flex max-w-2xl flex-col gap-4">
        <Field
          label={S.pharmacy.itemLabel}
          value={label}
          onChange={setLabel}
          autoFocus
          placeholder={S.pharmacy.itemLabelPlaceholder}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={S.pharmacy.itemUnit}
            value={unit}
            onChange={setUnit}
            placeholder={S.pharmacy.itemUnitPlaceholder}
          />
          <NumberInput
            label={S.pharmacy.initialQty}
            minValue={0}
            value={qty}
            onChange={(n) => setQty(Number.isNaN(n) ? 0 : n)}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberInput
            label={S.pharmacy.reorderThreshold}
            minValue={0}
            value={threshold}
            onChange={setThreshold}
            placeholder={S.pharmacy.reorderPlaceholder}
          />
          <DateField label={S.pharmacy.expiryDate} value={expiry} onChange={setExpiry} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" isDisabled={busy || !label.trim()}>
            {busy ? S.common.loading : S.pharmacy.createItem}
          </Button>
          <Button variant="quiet" onPress={onCancel}>
            {S.pharmacy.cancel}
          </Button>
        </div>
      </form>
    </Card>
  )
}
