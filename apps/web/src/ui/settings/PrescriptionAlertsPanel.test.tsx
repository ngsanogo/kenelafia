// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { TelemetrySafetyRuleSummary } from '@kenelafia/api-contract'
import { S } from '@/i18n'
import * as telemetryPush from '@/sync/telemetryPush'
import { PrescriptionAlertsPanel, rankAlertRules } from './PrescriptionAlertsPanel'

const T = S.clinicalContent.alerts

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const allergy: TelemetrySafetyRuleSummary = {
  rule: 'allergy-class',
  blocked: 8,
  overridden: 6,
  warned: 0,
}
const dose: TelemetrySafetyRuleSummary = { rule: 'dose-high', blocked: 10, overridden: 1, warned: 0 }
const duplicate: TelemetrySafetyRuleSummary = {
  rule: 'duplicate-ingredient',
  blocked: 0,
  overridden: 0,
  warned: 12,
}

describe('PrescriptionAlertsPanel', () => {
  /**
   * The rule people click through is the one to review: an average over every rule would hide it
   * behind the rules they respect. Here the allergy rule blocks less often than the dose rule, and
   * is overridden three times out of four.
   */
  it('shows each rule with its override rate, the most overridden first', async () => {
    vi.spyOn(telemetryPush, 'fetchPrescriptionAlertRates').mockResolvedValue([dose, duplicate, allergy])
    render(<PrescriptionAlertsPanel siteId="site-1" />)

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      T.rules['allergy-class'],
      T.rules['dose-high'],
      T.rules['duplicate-ingredient'],
    ])
    expect(within(rows[0]).getByText('75 %')).toBeInTheDocument()
    expect(within(rows[1]).getByText('10 %')).toBeInTheDocument()
    // A rule that only warned has no rate: it never blocked anything to override.
    expect(within(rows[2]).getByText(T.noRate)).toBeInTheDocument()
    expect(within(rows[2]).getByText('12')).toBeInTheDocument()
  })

  it('says no alert was counted, rather than showing an empty table', async () => {
    vi.spyOn(telemetryPush, 'fetchPrescriptionAlertRates').mockResolvedValue([])
    render(<PrescriptionAlertsPanel siteId="site-1" />)
    expect(await screen.findByText(T.empty)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  /** A read that failed must not read as a facility where no rule ever fired. */
  it('says the read failed, and not that nothing was counted', async () => {
    vi.spyOn(telemetryPush, 'fetchPrescriptionAlertRates').mockRejectedValue(new Error('offline'))
    render(<PrescriptionAlertsPanel siteId="site-1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(T.loadError)
    expect(screen.queryByText(T.empty)).not.toBeInTheDocument()
  })
})

describe('rankAlertRules', () => {
  it('orders by rate, then by number of overrides, and puts the warning-only rules last', () => {
    const sameRate: TelemetrySafetyRuleSummary = {
      rule: 'interaction',
      blocked: 4,
      overridden: 3,
      warned: 0,
    }
    expect(rankAlertRules([duplicate, sameRate, dose, allergy]).map((r) => r.rule)).toEqual([
      'allergy-class',
      'interaction',
      'dose-high',
      'duplicate-ingredient',
    ])
  })
})
