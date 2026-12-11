import { useCallback } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { getInvoiceForTill } from '@/repo/billing'
import { resolveMerged } from '@/repo/patients'
import { useLoadable } from '@/ui/common/useLoadable'
import { BillingReceipt } from './BillingReceipt'

/**
 * Loads invoice + payments and shows the printable receipt overlay (cash desk quick pay).
 *
 * Through `useLoadable`: a read that fails — or an invoice this workstation cannot find — shows an
 * alert with a way out, instead of an overlay that never appears while the cashier waits for it.
 */
export function BillingReceiptOverlay({
  rt,
  site,
  invoiceId,
  onClose,
}: {
  rt: AppRuntime
  site: SiteSingleton
  invoiceId: string
  onClose: () => void
}) {
  const load = useCallback(async () => {
    // Lines already neutralised for a sensitive visit, read the till's way.
    const data = await getInvoiceForTill(rt.db, rt.repos, rt.readGuard, invoiceId)
    if (!data) throw new Error('The invoice to print is not on this workstation.')
    const patient = (await resolveMerged(rt.repos, data.invoice.patientId)) ?? undefined
    return { ...data, patient }
  }, [rt, invoiceId])
  const { data, loadError } = useLoadable(load, { fallbackMessage: S.errors.generic })

  if (loadError) {
    return (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-page/95 p-6">
        <div className="flex max-w-sm flex-col gap-3 rounded-lg bg-surface p-6 shadow-overlay">
          <p role="alert" className="text-sm text-alert">
            {loadError}
          </p>
          <Button onPress={onClose}>
            <X size={16} aria-hidden /> {S.documents.close}
          </Button>
        </div>
      </div>
    )
  }
  if (!data) return null

  return (
    <BillingReceipt
      site={site}
      invoice={data.invoice}
      payments={data.payments}
      patient={data.patient}
      onClose={onClose}
    />
  )
}
