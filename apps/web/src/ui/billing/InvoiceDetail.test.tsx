// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createInvoice, recordPayment } from '@/repo/billing'
import { S } from '@/i18n'
import { inFrancs } from '@/ui/common/inFrancs'
import { InvoiceDetail } from './InvoiceDetail'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}
const site = { name: 'CSCOM', city: 'Kati' } as unknown as SiteSingleton

function makeRt(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}
const session = { ctx, user: { role: ctx.role } } as unknown as Session

beforeEach(async () => {
  dbName = `test-invdetail-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built with a DEK — just like production. Without a key the repository writes in
  // plaintext (repository.ts:308): every sealed field then reads back off the raw row, hiding bugs
  // a real session would catch.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  })
})
afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('InvoiceDetail — loading resilience', () => {
  it('unknown invoice → error message + a way back (never stuck on the loading state)', async () => {
    render(
      <InvoiceDetail
        rt={makeRt()}
        session={session}
        site={site}
        invoiceId="inexistante"
        onBack={() => {}}
      />,
    )
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText(/introuvable/i)).toBeInTheDocument())
    expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument()
    // A way back is ALWAYS offered (no UI dead end).
    expect(screen.getByRole('button', { name: /retour/i })).toBeInTheDocument()
  })

  it('existing invoice → shows its number and its total', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    render(
      <InvoiceDetail rt={makeRt()} session={session} site={site} invoiceId={inv.id} onBack={() => {}} />,
    )
    await waitFor(() => expect(screen.getByText(new RegExp(inv.readableId))).toBeInTheDocument())
    // inFrancs(2000) appears on several rows (line total / invoice total / balance) → assert presence.
    expect(screen.getAllByText(inFrancs(2000)).length).toBeGreaterThan(0)
  })

  it('billing:read alone → read-only detail (no payment capture, no cancellation)', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    const readOnlySession = {
      ctx: {
        ...ctx,
        role: 'TechnicalSupport' as const,
        permissionOverrides: { grant: ['billing:read'], revoke: [] },
      },
      user: { role: 'TechnicalSupport' as const },
      permissionOverrides: { grant: ['billing:read' as const], revoke: [] },
    } as unknown as Session
    render(
      <InvoiceDetail
        rt={makeRt()}
        session={readOnlySession}
        site={site}
        invoiceId={inv.id}
        onBack={() => {}}
      />,
    )
    await waitFor(() => expect(screen.getByText(new RegExp(inv.readableId))).toBeInTheDocument())
    expect(screen.queryByLabelText(/montant/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /annuler la facture/i })).not.toBeInTheDocument()
  })

  it('a Cashier can collect but cannot reverse (CAI-06)', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Ibrahim'],
        gender: 'male',
        birthDate: '1985-03-12',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    // Seed the payment as admin, then open the detail as Cashier.
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const cashierSession = {
      ctx: { ...ctx, role: 'Cashier' as const },
      user: { role: 'Cashier' as const },
    } as unknown as Session
    render(
      <InvoiceDetail
        rt={makeRt()}
        session={cashierSession}
        site={site}
        invoiceId={inv.id}
        onBack={() => {}}
      />,
    )
    await waitFor(() => expect(screen.getByText(new RegExp(inv.readableId))).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /encaisser/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.billing.reverse })).not.toBeInTheDocument()
  })

  it('an administrator can reverse with a typed motif (CAI-06)', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Koné',
        given: ['Aïcha'],
        gender: 'female',
        birthDate: '1992-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <InvoiceDetail rt={makeRt()} session={session} site={site} invoiceId={inv.id} onBack={() => {}} />,
    )
    await waitFor(() => expect(screen.getByText(new RegExp(inv.readableId))).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: S.billing.reverse }))
    fireEvent.change(screen.getByLabelText(S.billing.reverseReason), {
      target: { value: 'Erreur de saisie' },
    })
    // Icon (disabled) + confirm share the same accessible name — confirm is the last one.
    const reverseButtons = screen.getAllByRole('button', { name: S.billing.reverse })
    fireEvent.click(reverseButtons[reverseButtons.length - 1])
    await waitFor(() => expect(screen.getByText(S.billing.reversedBadge)).toBeInTheDocument())
    expect(screen.getByText(/Erreur de saisie/)).toBeInTheDocument()
    confirmSpy.mockRestore()
  })

  it('refuses a blank reversal motif on screen (CAI-06)', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Sangaré',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1978-11-03',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <InvoiceDetail rt={makeRt()} session={session} site={site} invoiceId={inv.id} onBack={() => {}} />,
    )
    await waitFor(() => expect(screen.getByText(new RegExp(inv.readableId))).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: S.billing.reverse }))
    fireEvent.change(screen.getByLabelText(S.billing.reverseReason), { target: { value: '   ' } })
    const reverseButtons = screen.getAllByRole('button', { name: S.billing.reverse })
    fireEvent.click(reverseButtons[reverseButtons.length - 1])
    await waitFor(() => expect(screen.getByText(S.billing.errReverseReason)).toBeInTheDocument())
    expect(screen.queryByText(S.billing.reversedBadge)).not.toBeInTheDocument()
    expect(confirmSpy).not.toHaveBeenCalled()
    confirmSpy.mockRestore()
  })

  it('cancelling the confirm leaves the payment active (CAI-06)', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Coulibaly',
        given: ['Fatou'],
        gender: 'female',
        birthDate: '1988-04-20',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(
      <InvoiceDetail rt={makeRt()} session={session} site={site} invoiceId={inv.id} onBack={() => {}} />,
    )
    await waitFor(() => expect(screen.getByText(new RegExp(inv.readableId))).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: S.billing.reverse }))
    fireEvent.change(screen.getByLabelText(S.billing.reverseReason), {
      target: { value: 'Je change d’avis' },
    })
    const reverseButtons = screen.getAllByRole('button', { name: S.billing.reverse })
    fireEvent.click(reverseButtons[reverseButtons.length - 1])
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled())
    expect(screen.queryByText(S.billing.reversedBadge)).not.toBeInTheDocument()
    // Motif form stays open — cancel only aborted the confirm, not the editor.
    expect(screen.getByLabelText(S.billing.reverseReason)).toBeInTheDocument()
    confirmSpy.mockRestore()
  })
})
