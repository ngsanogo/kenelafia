import { describe, expect, it } from 'vitest'
import { buildFinancialReport, financialCsvFileName, financialJournalCsv } from './financial'

describe('buildFinancialReport (RAP-02)', () => {
  it('nets collections by method and attributes them to the encounter clinician', () => {
    const report = buildFinancialReport({
      siteName: 'CSCOM',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      payments: [
        {
          id: 'p1',
          invoiceId: 'inv-1',
          method: 'cash',
          amountXof: 3000,
          direction: 'in',
          receivedAt: '2026-10-05T10:00:00.000Z',
          createdBy: 'cashier-1',
          patientId: 'pat-a',
          receiptNo: 'R-2026-P01-0001',
        },
        {
          id: 'p2',
          invoiceId: 'inv-1',
          method: 'cash',
          amountXof: 500,
          direction: 'reversal',
          receivedAt: '2026-10-06T10:00:00.000Z',
          createdBy: 'admin-1',
          patientId: 'pat-a',
          receiptNo: 'R-2026-P01-0002',
        },
        {
          id: 'p3',
          invoiceId: 'inv-2',
          method: 'insurance-tp',
          amountXof: 2000,
          direction: 'in',
          receivedAt: '2026-10-07T10:00:00.000Z',
          createdBy: 'cashier-1',
          patientId: 'pat-b',
        },
        // Outside the period — ignored.
        {
          id: 'p4',
          invoiceId: 'inv-2',
          method: 'cash',
          amountXof: 999,
          direction: 'in',
          receivedAt: '2026-09-01T10:00:00.000Z',
          createdBy: 'cashier-1',
          patientId: 'pat-b',
        },
      ],
      invoices: [
        {
          id: 'inv-1',
          status: 'issued',
          issuedAt: '2026-10-05T09:00:00.000Z',
          encounterId: 'enc-1',
          createdBy: 'issuer-1',
          lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2500, quantity: 1 }],
        },
        {
          id: 'inv-2',
          status: 'issued',
          issuedAt: '2026-10-07T09:00:00.000Z',
          createdBy: 'issuer-2',
          lines: [{ label: 'Acte', category: 'procedure', unitPriceXof: 2000, quantity: 1 }],
        },
      ],
      encounterPractitioner: new Map([['enc-1', 'dr-aminata']]),
      outstanding: [
        { patientId: 'pat-c', balanceXof: 1500, invoiceCount: 1 },
        { patientId: 'pat-d', balanceXof: 500, invoiceCount: 2 },
      ],
    })

    // Only what the desk holds: the 2 000 insurer share is owed, reported as tiers-payant.
    expect(report.collectedTotalXof).toBe(2500)
    expect(report.byMethod).toEqual([
      { key: 'cash', amountXof: 2500 },
      { key: 'insurance-tp', amountXof: 2000 },
    ])
    expect(report.coverageCollectedXof).toBe(2000)
    expect(report.billedByCategory).toEqual([
      { key: 'consultation', amountXof: 2500 },
      { key: 'procedure', amountXof: 2000 },
    ])
    expect(report.byClinician).toEqual([{ key: 'dr-aminata', amountXof: 2500 }])
    expect(report.outstandingPatients).toBe(2)
    expect(report.outstandingTotalXof).toBe(2000)
    expect(report.journal).toHaveLength(3)
  })

  it('exports a semicolon CSV journal for accounting (CAI-11)', () => {
    const report = buildFinancialReport({
      siteName: 'CSCOM',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      payments: [
        {
          id: 'p1',
          invoiceId: 'inv-1',
          method: 'mobile-money',
          amountXof: 1000,
          direction: 'in',
          receivedAt: '2026-10-05T10:00:00.000Z',
          createdBy: 'u1',
          patientId: 'pat-a',
          receiptNo: 'R-2026-P01-0009',
        },
      ],
      invoices: [],
      encounterPractitioner: new Map(),
      outstanding: [],
    })
    const csv = financialJournalCsv(report, 'XOF')
    expect(csv.split('\n')[0]).toContain('receivedAt;receiptNo;invoiceId')
    expect(csv).toContain('mobile-money')
    expect(csv).toContain('R-2026-P01-0009')
    expect(csv).toContain('1000')
    // Another currency is named in the heading, and its cents take the comma a spreadsheet reads.
    const inEuros = financialJournalCsv(
      { ...report, journal: [{ ...report.journal[0], amountXof: 2_650, direction: 'reversal' }] },
      'EUR',
    )
    expect(inEuros.split('\n')[0]).toContain('amountEur;effectEur')
    expect(inEuros).toContain(';26,5;-26,5;')
    expect(financialCsvFileName(report)).toBe('recettes-2026-10-01_2026-10-31.csv')
  })
})
