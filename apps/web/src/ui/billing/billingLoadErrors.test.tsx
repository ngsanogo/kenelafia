// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'

/**
 * A billing read that fails is an alert, never an empty grid with an offer to seed a second one,
 * and never an overlay the cashier waits for forever (`useLoadable`).
 *
 * Sabotage: in InvoiceEditor, drop the `tariffsError` branch of `LineEditor` — the first case shows
 * « Charger les tarifs courants » over a failed read and goes red.
 */

const listTariffs = vi.hoisted(() => vi.fn())
const getInvoiceForTill = vi.hoisted(() => vi.fn())
vi.mock('@/repo/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/billing')>()),
  listTariffs,
  getInvoiceForTill,
}))

import { InvoiceEditor } from './InvoiceEditor'
import { TariffGrid } from './TariffGrid'
import { BillingReceiptOverlay } from './BillingReceiptOverlay'
import { foundPatients } from '@/test/foundPatients'

const patient = {
  id: 'p-1',
  family: 'Diallo',
  given: ['Fatou'],
  birthDate: '1988-03-02',
  readableId: 'CAB-1',
} as unknown as Patient
const rt = {
  db: {},
  repos: {},
  patientIndex: { search: () => foundPatients(patient) },
} as unknown as AppRuntime
const session = {
  user: { id: 'u1', role: 'MedicalSecretary' },
  ctx: { role: 'MedicalSecretary', userId: 'u1', siteId: 's1', deviceId: 'd1' },
} as unknown as Session

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('billing reads that fail', () => {
  it('InvoiceEditor: the fee grid read failing is an alert, not « the grid is empty »', async () => {
    listTariffs.mockRejectedValue(new Error('disk'))
    render(<InvoiceEditor rt={rt} session={session} onIssued={() => {}} onCancel={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /Diallo Fatou/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.billing.catalogEmpty)).toBeNull()
    expect(screen.queryByRole('button', { name: S.billing.seedCatalog })).toBeNull()
  })

  it('InvoiceEditor: an empty grid still offers the default tariffs to who sets the prices', async () => {
    listTariffs.mockResolvedValue([])
    // Loading the common tariffs writes the price list: a physician may, the desk may not.
    const physician = {
      user: { id: 'u2', role: 'Physician' },
      ctx: { role: 'Physician', userId: 'u2', siteId: 's1', deviceId: 'd1' },
    } as unknown as Session
    render(<InvoiceEditor rt={rt} session={physician} onIssued={() => {}} onCancel={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /Diallo Fatou/ }))
    expect(await screen.findByRole('button', { name: S.billing.seedCatalog })).toBeInTheDocument()
  })

  it('TariffGrid: a failed read shows the failure and no seed offer', async () => {
    listTariffs.mockRejectedValue(new Error('disk'))
    render(<TariffGrid rt={rt} session={session} onBack={() => {}} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.billing.tariffEmpty)).toBeNull()
    expect(screen.queryByRole('button', { name: S.billing.tariffSeed })).toBeNull()
  })

  it('BillingReceiptOverlay: a missing invoice is said, with a way out', async () => {
    getInvoiceForTill.mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(
      <BillingReceiptOverlay
        rt={rt}
        site={{ name: 'Cabinet' } as SiteSingleton}
        invoiceId="inv-1"
        onClose={onClose}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    fireEvent.click(screen.getByRole('button', { name: S.documents.close }))
    expect(onClose).toHaveBeenCalled()
  })
})
