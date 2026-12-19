// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createTariff, listTariffs } from '@/repo/billing'
import { CurrencyProvider } from '@/ui/common/money'
import { TariffGrid } from './TariffGrid'
import { S } from '@/i18n'
import { inFrancs } from '@/ui/common/inFrancs'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Role } from '@kenelafia/api-contract'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

function makeRt(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}

/** Session whose ROLE drives `sessionCan` — `ctx` stays the writing admin for seeding. */
function makeSession(role: Role = 'ItAdmin'): Session {
  return { ctx, user: { role } } as unknown as Session
}

beforeEach(async () => {
  db = openDb(`test-tariffgrid-${dbCounter++}`)
  // Repositories built WITH a DEK, like production: `label`, `priceXof` and `active` live only in
  // the `enc` envelope. Without a key the rows would be written in PLAINTEXT and this suite would
  // pass over a grid that production cannot read.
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
  await db.delete()
})

async function seedGrid() {
  await createTariff(
    db,
    repos,
    { code: 'EXAM-GLY', label: 'Glycémie', category: 'investigation', priceXof: 1000 },
    ctx,
  )
  await createTariff(
    db,
    repos,
    { code: 'CONSULT-GEN', label: 'Consultation générale', category: 'consultation', priceXof: 2000 },
    ctx,
  )
}

describe('TariffGrid', () => {
  it('shows the site prices, read back through the sealed envelope', async () => {
    await seedGrid()
    render(<TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />)

    // The price proves hydration ran: `priceXof` exists only inside `enc`.
    expect(await screen.findByText('Consultation générale')).toBeInTheDocument()
    expect(screen.getByText(inFrancs(2000))).toBeInTheDocument()
    expect(screen.getByText(inFrancs(1000))).toBeInTheDocument()
  })

  it('takes and shows the cents of a facility that counts in euros', async () => {
    render(
      <CurrencyProvider currency="EUR">
        <TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />
      </CurrencyProvider>,
    )
    await screen.findByRole('button', { name: S.billing.tariffSeed })
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'CONSULT-GEN' } })
    fireEvent.change(screen.getByLabelText(/^Libellé/), { target: { value: 'Consultation' } })
    const price = screen.getByLabelText('Prix (€)')
    fireEvent.change(price, { target: { value: '26,50' } })
    fireEvent.blur(price)
    fireEvent.click(screen.getByRole('button', { name: /Ajouter le tarif/ }))

    expect(await screen.findByText(/^26,50\s€$/)).toBeInTheDocument()
    expect((await listTariffs(db, repos)).map((t) => t.priceXof)).toEqual([2_650])
  })

  it('orders the sections by the visit, not alphabetically', async () => {
    await seedGrid()
    render(<TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />)
    await screen.findByText('Consultation générale')

    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    // `listTariffs` returns investigation BEFORE consultation (alphabetical); the grid must not.
    expect(headings.indexOf('Consultations')).toBeLessThan(headings.indexOf('Examens'))
  })

  it('offers to load the common tariffs when the grid is empty', async () => {
    render(<TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />)
    const seed = await screen.findByRole('button', { name: /Charger les tarifs courants/ })

    fireEvent.click(seed)

    // Proof at the SOURCE, not on screen: the grid really was written.
    await waitFor(async () => {
      expect((await listTariffs(db, repos)).length).toBeGreaterThan(0)
    })
  })

  it('refuses a duplicate code BEFORE writing it', async () => {
    await seedGrid()
    render(<TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />)
    await screen.findByText('Consultation générale')

    // Same code, different case and spacing — `createTariff` only trims, so it would accept it.
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: '  consult-gen  ' } })
    fireEvent.change(screen.getByLabelText(/^Libellé/), { target: { value: 'Doublon' } })

    expect(await screen.findByText(/Ce code est déjà utilisé/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Ajouter le tarif/ })).toBeDisabled()
    expect(await listTariffs(db, repos)).toHaveLength(2)
  })

  it('lets a permitted user rename a tariff, and stores it', async () => {
    await seedGrid()
    render(<TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />)
    await screen.findByText('Consultation générale')

    fireEvent.click(screen.getAllByRole('button', { name: 'Modifier' })[0])
    const label = await screen.findByDisplayValue('Consultation générale')
    fireEvent.change(label, { target: { value: 'Consultation adulte' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))

    // Proof at the SOURCE: re-read through the sealed envelope, not off the screen.
    await waitFor(async () => {
      const grid = await listTariffs(db, repos)
      expect(grid.find((t) => t.code === 'CONSULT-GEN')?.label).toBe('Consultation adulte')
    })
  })

  it('retires a tariff without deleting it (past invoices quote the code)', async () => {
    await seedGrid()
    render(<TariffGrid rt={makeRt()} session={makeSession()} onBack={() => {}} />)
    await screen.findByText('Consultation générale')

    fireEvent.click(screen.getAllByRole('button', { name: 'Retirer' })[0])

    await waitFor(async () => {
      const active = await listTariffs(db, repos)
      const all = await listTariffs(db, repos, { includeInactive: true })
      expect(active).toHaveLength(1)
      expect(all).toHaveLength(2)
    })
  })

  // Nurse holds billing:read only; the cashier and the desk run the till (billing:manage) but do
  // not set the prices (billing:tariffs). All three read the grid and change nothing.
  it.each(['Nurse', 'Cashier', 'MedicalSecretary'] as const)(
    'shows the grid but NO edit control to %s, who may not set the prices',
    async (role) => {
      await seedGrid()
      render(<TariffGrid rt={makeRt()} session={makeSession(role)} onBack={() => {}} />)

      expect(await screen.findByText('Consultation générale')).toBeInTheDocument()
      expect(screen.getByText(/pas la modifier/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Modifier' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: S.billing.tariffDeactivate })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Ajouter le tarif/ })).not.toBeInTheDocument()
    },
  )
})
