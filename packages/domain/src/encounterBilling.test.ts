import { describe, it, expect } from 'vitest'
import {
  consultTariffCodeForProgram,
  invoiceLineFromTariff,
  invoiceLinesForVisit,
  NEUTRAL_CONSULTATION_LINE_LABEL,
} from './encounterBilling'
import type { InvoiceLine, Tariff } from './entities'

describe('consultTariffCodeForProgram', () => {
  it('maps CPN to CONSULT-CPN', () => {
    expect(consultTariffCodeForProgram('cpn')).toBe('CONSULT-CPN')
  })

  it('maps surgery to CONSULT-SPEC', () => {
    expect(consultTariffCodeForProgram('surgery')).toBe('CONSULT-SPEC')
  })

  it('maps general programs to CONSULT-GEN', () => {
    expect(consultTariffCodeForProgram('general-medicine')).toBe('CONSULT-GEN')
    expect(consultTariffCodeForProgram('malaria')).toBe('CONSULT-GEN')
  })
})

describe('invoiceLineFromTariff', () => {
  it('copies tariff fields into a quantity-1 line', () => {
    const tariff = {
      id: 't1',
      kind: 'Tariff',
      code: 'CONSULT-GEN',
      label: 'Consultation générale',
      category: 'consultation',
      priceXof: 2000,
      active: true,
      del: 0,
      updatedAtHlc: '1',
    } as Tariff
    expect(invoiceLineFromTariff(tariff)).toEqual({
      tariffCode: 'CONSULT-GEN',
      label: 'Consultation générale',
      category: 'consultation',
      unitPriceXof: 2000,
      quantity: 1,
    })
  })
})

describe('invoiceLinesForVisit (CAI-09)', () => {
  const lines: InvoiceLine[] = [
    {
      tariffCode: 'CONSULT-CPN',
      label: 'Consultation prénatale',
      category: 'consultation',
      unitPriceXof: 2500,
      quantity: 1,
    },
    {
      label: 'Test VIH',
      category: 'investigation',
      unitPriceXof: 1500,
      quantity: 1,
    },
  ]

  it('leaves labels alone for an ordinary (or unmarked) visit', () => {
    expect(invoiceLinesForVisit(lines, undefined).map((l) => l.label)).toEqual([
      'Consultation prénatale',
      'Test VIH',
    ])
    expect(invoiceLinesForVisit(lines, false).map((l) => l.label)).toEqual([
      'Consultation prénatale',
      'Test VIH',
    ])
  })

  it('replaces every line label with the neutral consultation wording on a sensitive visit', () => {
    const out = invoiceLinesForVisit(lines, true)
    expect(out.map((l) => l.label)).toEqual([
      NEUTRAL_CONSULTATION_LINE_LABEL,
      NEUTRAL_CONSULTATION_LINE_LABEL,
    ])
    // Prices stay — only the wording on the till paper is neutralized.
    expect(out.map((l) => l.unitPriceXof)).toEqual([2500, 1500])
  })
})
