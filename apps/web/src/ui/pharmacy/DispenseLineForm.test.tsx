// @vitest-environment jsdom
/**
 * The dispense form turns each refusal of `dispensePrescriptionLine` into its own sentence. Sabotage:
 * drop the `PrescriptionSupersededError` branch — the pharmacist reads the generic failure and is
 * not told to dispense the revision instead.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Prescription } from '@kenelafia/domain/entities'
import type { WriteContext } from '@/repo/repository'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import { S } from '@/i18n'

const dispensePrescriptionLine = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptionDispensing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptionDispensing')>()),
  dispensePrescriptionLine,
}))

const { PrescriptionSupersededError } = await import('@/repo/prescriptionDispensing')
const { PrescriptionSealBrokenError } = await import('@/repo/prescriptions')
const { DispenseLineForm } = await import('./DispenseLineForm')

const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'Nurse' }
const line = { label: 'Paracétamol 500 mg', dosage: '1 cp x3/j', quantity: 21 }
const rx = {
  id: 'rx-1',
  kind: 'Prescription',
  patientId: 'p-1',
  prescribedAt: '2026-10-01T08:00:00.000Z',
  status: 'active',
  lines: [line],
} as Prescription
const rt = { db: {}, repos: {} } as unknown as ModuleScreenProps['rt']

function renderForm(onError: (msg: string) => void) {
  render(
    <ul>
      <DispenseLineForm
        rx={rx}
        lineIndex={0}
        line={line}
        stockOptions={[{ key: 'st-1', label: 'Paracétamol 500 mg (40 cp)' }]}
        stockItems={[
          { id: 'st-1', label: 'Paracétamol 500 mg' },
          { id: 'st-2', label: 'Amoxicilline 500 mg' },
        ]}
        rt={rt}
        ctx={ctx}
        onDone={() => undefined}
        onError={onError}
      />
    </ul>,
  )
  fireEvent.click(screen.getByRole('button', { name: S.pharmacy.dispenseFromRx }))
}

afterEach(() => {
  cleanup()
  dispensePrescriptionLine.mockReset()
})

describe('DispenseLineForm', () => {
  it('pre-selects the stock item whose label matches the prescription line', () => {
    render(
      <ul>
        <DispenseLineForm
          rx={rx}
          lineIndex={0}
          line={line}
          stockOptions={[
            { key: 'st-2', label: 'Amoxicilline (10 cp)' },
            { key: 'st-1', label: 'Paracétamol 500 mg (40 cp)' },
          ]}
          stockItems={[
            { id: 'st-2', label: 'Amoxicilline 500 mg' },
            { id: 'st-1', label: 'Paracétamol 500 mg' },
          ]}
          rt={rt}
          ctx={ctx}
          onDone={() => undefined}
          onError={() => undefined}
        />
      </ul>,
    )
    const select = screen.getByTestId('hidden-select-container').querySelector('select')
    expect(select).toHaveValue('st-1')
  })

  it('proposes no stock item when none carries the prescribed medicine, and dispenses nothing', () => {
    render(
      <ul>
        <DispenseLineForm
          rx={rx}
          lineIndex={0}
          line={line}
          stockOptions={[{ key: 'st-2', label: 'Amoxicilline 500 mg (10 cp)' }]}
          stockItems={[{ id: 'st-2', label: 'Amoxicilline 500 mg' }]}
          rt={rt}
          ctx={ctx}
          onDone={() => undefined}
          onError={() => undefined}
        />
      </ul>,
    )
    const button = screen.getByRole('button', { name: S.pharmacy.dispenseFromRx })
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(dispensePrescriptionLine).not.toHaveBeenCalled()
    expect(screen.getByText(S.common.selectPlaceholder)).toBeInTheDocument()
  })

  it('tells the pharmacist to dispense the revision when the prescription was replaced', async () => {
    dispensePrescriptionLine.mockRejectedValue(new PrescriptionSupersededError())
    const onError = vi.fn()
    renderForm(onError)
    await waitFor(() => expect(onError).toHaveBeenCalledWith(S.pharmacy.supersededNoDispense))
  })

  it('keeps the broken-seal sentence for a prescription altered since issue', async () => {
    dispensePrescriptionLine.mockRejectedValue(new PrescriptionSealBrokenError())
    const onError = vi.fn()
    renderForm(onError)
    await waitFor(() => expect(onError).toHaveBeenCalledWith(S.pharmacy.sealBrokenNoDispense))
  })
})
