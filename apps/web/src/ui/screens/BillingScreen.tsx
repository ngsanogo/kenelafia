import { useEffect, useState } from 'react'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import { InvoiceList } from '@/ui/billing/InvoiceList'
import { InvoiceEditor } from '@/ui/billing/InvoiceEditor'
import { InvoiceDetail } from '@/ui/billing/InvoiceDetail'
import { TariffGrid } from '@/ui/billing/TariffGrid'
import { CashClosingPanel } from '@/ui/billing/CashClosingPanel'
import { FinancialReportPanel } from '@/ui/billing/FinancialReportPanel'
import { CoverageBordereauxPanel } from '@/ui/billing/CoverageBordereauxPanel'

/**
 * Screen for the "billing" module (step 2.3) — internal mini-router (list → new invoice →
 * detail → tariff grid → cash closing → financial report → bordereaux), modeled on PatientsScreen.
 * Collections happen in the cash queue and in invoice detail. The shell (Workspace) only
 * knows the "billing" tab. Invoices, payments and tariffs replicate across workstations;
 * cash closings too. Financial aggregates and coverage bordereaux stay on-device.
 */
type BillingView =
  | { name: 'list' }
  | { name: 'new' }
  | { name: 'detail'; id: string }
  | { name: 'tariffs' }
  | { name: 'closing' }
  | { name: 'financial' }
  | { name: 'bordereaux' }

export function BillingScreen({ rt, session, site, intent }: ModuleScreenProps) {
  const [view, setView] = useState<BillingView>(() =>
    intent?.kind === 'open-invoice' ? { name: 'detail', id: intent.invoiceId } : { name: 'list' },
  )

  // Deep-link from patient chart or consultation: same Billing tab already open.
  useEffect(() => {
    if (intent?.kind === 'open-invoice') {
      setView({ name: 'detail', id: intent.invoiceId })
    }
  }, [intent])

  const inner =
    view.name === 'new' ? (
      <InvoiceEditor
        rt={rt}
        session={session}
        onIssued={(invoice) => setView({ name: 'detail', id: invoice.id })}
        onCancel={() => setView({ name: 'list' })}
      />
    ) : view.name === 'tariffs' ? (
      <TariffGrid rt={rt} session={session} onBack={() => setView({ name: 'list' })} />
    ) : view.name === 'closing' ? (
      <CashClosingPanel rt={rt} session={session} onBack={() => setView({ name: 'list' })} />
    ) : view.name === 'financial' ? (
      <FinancialReportPanel rt={rt} site={site} onBack={() => setView({ name: 'list' })} />
    ) : view.name === 'bordereaux' ? (
      <CoverageBordereauxPanel rt={rt} site={site} onBack={() => setView({ name: 'list' })} />
    ) : view.name === 'detail' ? (
      <InvoiceDetail
        rt={rt}
        session={session}
        site={site}
        invoiceId={view.id}
        onBack={() => setView({ name: 'list' })}
      />
    ) : (
      <InvoiceList
        rt={rt}
        session={session}
        site={site}
        onOpen={(id) => setView({ name: 'detail', id })}
        onNew={() => setView({ name: 'new' })}
        onOpenTariffs={() => setView({ name: 'tariffs' })}
        onOpenClosing={() => setView({ name: 'closing' })}
        onOpenFinancial={() => setView({ name: 'financial' })}
        onOpenBordereaux={() => setView({ name: 'bordereaux' })}
      />
    )

  return inner
}
