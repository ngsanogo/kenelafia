// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S } from '@/i18n'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories } from '@/repo/repositories'
import type { Invoice } from '@kenelafia/domain/entities'

const loadWorklistData = vi.hoisted(() => vi.fn())
vi.mock('@/repo/worklist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/worklist')>()),
  loadWorklistData,
}))

import { WorklistPanel } from './WorklistPanel'

let counter = 0
let db: KenelafiaDB
let rt: AppRuntime
const session = {
  user: { role: 'Cashier', id: 'u1', username: 'caisse', name: 'Caisse' },
  ctx: { role: 'Cashier', userId: 'u1', siteId: 's1', deviceId: 'd1' },
} as unknown as Session

beforeEach(async () => {
  db = openDb(`test-worklist-unpaid-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  rt = {
    db,
    repos: makeRepositories(db, keys),
    patientIndex: {
      remindersExcludedIds: () => new Set<string>(),
      all: () => [],
    },
  } as unknown as AppRuntime
})
afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(db.name)
})

describe('WorklistPanel — unpaid invoices', () => {
  it('opens the invoice in Billing when onOpenInvoice is provided', async () => {
    const invoice = {
      id: 'inv-99',
      patientId: 'pat-1',
      readableId: 'F-26-P01-0042',
    } as Invoice
    loadWorklistData.mockResolvedValue({
      overdue: [],
      toConfirm: [],
      unpaid: [{ invoice, balanceXof: 3500, status: 'unpaid' as const }],
      lost: [],
      epi: [],
      contacted: new Set<string>(),
    })
    const onOpenInvoice = vi.fn()
    const onOpenPatient = vi.fn()
    render(
      <WorklistPanel
        rt={rt}
        session={session}
        agenda={false}
        billing
        recallsBySms={false}
        onOpenPatient={onOpenPatient}
        onOpenInvoice={onOpenInvoice}
      />,
    )
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: S.worklist.unpaidTitle })).toBeInTheDocument(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.agenda.unknownPatient }))
    expect(onOpenInvoice).toHaveBeenCalledWith('inv-99')
    expect(onOpenPatient).not.toHaveBeenCalled()
  })
})
