import { describe, expect, it } from 'vitest'
import type { Invoice, Tariff } from './entities'
import {
  buildDispenseInvoiceLine,
  billedDispenseMovementIds,
  GENERIC_MEDICATION_TARIFF_CODE,
  isUnbilledDispenseMovement,
  medicationTariffCode,
} from './prescriptionBilling'

function tariff(code: string, priceXof: number): Tariff {
  return {
    id: code,
    kind: 'Tariff',
    siteId: 's',
    originDeviceId: 'd',
    version: 1,
    createdAt: '',
    createdBy: 'u',
    createdDevice: 'd',
    updatedAt: '',
    updatedBy: 'u',
    updatedDevice: 'd',
    updatedAtHlc: '',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    code,
    label: code,
    category: 'medication',
    priceXof,
    active: true,
  }
}

describe('medicationTariffCode', () => {
  it('prefixes catalog codes with MED-', () => {
    expect(medicationTariffCode({ code: 'PARA-500' })).toBe('MED-PARA-500')
  })
})

describe('buildDispenseInvoiceLine', () => {
  const map = new Map([
    ['MED-PARA-500', tariff('MED-PARA-500', 75)],
    [GENERIC_MEDICATION_TARIFF_CODE, tariff(GENERIC_MEDICATION_TARIFF_CODE, 500)],
  ])

  it('uses the dedicated tariff when available', () => {
    const line = buildDispenseInvoiceLine(
      { label: 'Paracétamol 500 mg', code: 'PARA-500', dosage: '1/j' },
      10,
      map,
    )
    expect(line?.tariffCode).toBe('MED-PARA-500')
    expect(line?.quantity).toBe(10)
  })

  it('falls back to MED-GENERIC for free lines', () => {
    const line = buildDispenseInvoiceLine({ label: 'Sirop maison', dosage: '5 mL/j' }, 2, map)
    expect(line?.tariffCode).toBe(GENERIC_MEDICATION_TARIFF_CODE)
    expect(line?.label).toBe('Sirop maison')
  })
})

describe('isUnbilledDispenseMovement', () => {
  it('detects movements not yet linked to an invoice', () => {
    const billed = billedDispenseMovementIds([{ id: 'inv-1', sourceMovementIds: ['mv-2'] } as Invoice])
    expect(
      isUnbilledDispenseMovement({ id: 'mv-1', type: 'dispense', prescriptionId: 'rx-1' }, billed),
    ).toBe(true)
    expect(
      isUnbilledDispenseMovement({ id: 'mv-2', type: 'dispense', prescriptionId: 'rx-1' }, billed),
    ).toBe(false)
    expect(
      isUnbilledDispenseMovement(
        { id: 'mv-3', type: 'dispense', prescriptionId: 'rx-1', invoiceId: 'inv-0' },
        billed,
      ),
    ).toBe(false)
  })
})
