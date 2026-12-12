// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createInvoice } from '@/repo/billing'
import { PatientBillingPanel } from './PatientBillingPanel'
import { S, fmt } from '@/i18n'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
let invoiceId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  dbName = `test-patient-billing-panel-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built with a DEK, as in production: without a key the repo writes in plaintext and
  // the suite would stay green on broken code.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
  const inv = await createInvoice(
    db,
    repos,
    {
      patientId,
      lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
    },
    ctx,
  )
  invoiceId = inv.id
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('PatientBillingPanel — invoice deep-link', () => {
  it('calls onOpenInvoice when an actionable invoice is clicked', async () => {
    const onOpenInvoice = vi.fn()
    render(
      <PatientBillingPanel
        rt={{ db, repos } as never}
        patientId={patientId}
        onOpenInvoice={onOpenInvoice}
      />,
    )

    const button = await screen.findByRole('button', { name: new RegExp(S.encounter.viewInvoice) })
    fireEvent.click(button)

    expect(onOpenInvoice).toHaveBeenCalledWith(invoiceId)
  })

  it('renders a non-clickable list when onOpenInvoice is absent', async () => {
    render(<PatientBillingPanel rt={{ db, repos } as never} patientId={patientId} />)

    await screen.findByRole('heading', { name: S.patient.billingTitle })
    expect(screen.queryByRole('button', { name: new RegExp(S.encounter.viewInvoice) })).toBeNull()
  })

  it('shows the outstanding total when the patient still owes (CAI-08)', async () => {
    render(<PatientBillingPanel rt={{ db, repos } as never} patientId={patientId} />)
    await screen.findByRole('heading', { name: S.patient.billingTitle })
    expect(
      screen.getByText(fmt(S.patient.billingOutstanding, { amount: inFrancs(2000), n: 1 })),
    ).toBeInTheDocument()
  })

  it('shows a loading skeleton, not a bare line, before invoices arrive (#298)', async () => {
    // First render is the loading frame (the read resolves a microtask later): it renders
    // <ListSkeleton> (role="status"), which a screen reader can announce — a bare <p> would not.
    render(<PatientBillingPanel rt={{ db, repos } as never} patientId={patientId} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})
