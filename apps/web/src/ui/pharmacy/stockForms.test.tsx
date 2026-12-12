// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { StockItem } from '@kenelafia/domain/entities'
import type { WriteContext } from '@/repo/repository'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import { S } from '@/i18n'

const createStockItem = vi.hoisted(() => vi.fn())
const receiveStock = vi.hoisted(() => vi.fn())
vi.mock('@/repo/pharmacy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/pharmacy')>()),
  createStockItem,
  receiveStock,
}))

const { AddItemForm } = await import('./AddItemForm')
const { ReceiveForm } = await import('./ReceiveForm')

const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'Nurse' }
const rt = { db: {}, repos: {} } as unknown as ModuleScreenProps['rt']

function type(label: string, value: string) {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('a quantity entered in the stock', () => {
  it('takes a thousand written with its space, where it used to record none', async () => {
    const onAdded = vi.fn()
    render(<AddItemForm rt={rt} ctx={ctx} onCancel={() => {}} onAdded={onAdded} />)
    type(S.pharmacy.itemLabel, 'Paracétamol 500 mg')
    type(S.pharmacy.initialQty, '1 000')
    type(S.pharmacy.reorderThreshold, '200')
    fireEvent.click(screen.getByRole('button', { name: S.pharmacy.createItem }))
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith('Paracétamol 500 mg'))
    expect(createStockItem.mock.calls[0][2]).toMatchObject({
      quantityOnHand: 1_000,
      reorderThreshold: 200,
    })
  })

  it('says that a delivery needs its quantity', async () => {
    const onReceived = vi.fn()
    render(
      <ReceiveForm
        item={{ id: 'st-1', label: 'Paracétamol 500 mg' } as StockItem}
        rt={rt}
        ctx={ctx}
        onCancel={() => {}}
        onReceived={onReceived}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: S.pharmacy.receive }))
    expect(screen.getByText(S.common.required)).toBeInTheDocument()
    expect(receiveStock).not.toHaveBeenCalled()

    type(S.pharmacy.receiveQty, '1 200')
    fireEvent.click(screen.getByRole('button', { name: S.pharmacy.receive }))
    await waitFor(() => expect(onReceived).toHaveBeenCalled())
    expect(receiveStock.mock.calls[0][3]).toBe(1_200)
  })
})
