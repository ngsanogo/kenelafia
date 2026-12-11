// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { BackupRiskBanner } from './BackupRiskBanner'

/**
 * What this test covers: what the SCREEN shows. The rule itself (what is at risk, and since when) is
 * proven as a pure unit in `domain/backupRisk.test.ts` — not replayed here.
 */

afterEach(cleanup)

describe('BackupRiskBanner', () => {
  it('stays SILENT when nothing is at risk', () => {
    const { container } = render(
      <BackupRiskBanner risk={{ level: 'ok', atRiskCount: 0, atRiskDays: 0 }} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('warns with hard numbers: what is exposed, and since when', () => {
    render(
      <BackupRiskBanner
        risk={{ level: 'warn', atRiskCount: 7, atRiskDays: 2, atRiskSince: '2026-07-14T08:00:00Z' }}
      />,
    )
    const text = screen.getByRole('status').textContent ?? ''
    expect(text).toContain('7') // exactly how many
    expect(text).toContain('2') // since when
    expect(text).toMatch(/Sauvegardez ou synchronisez/) // what to do about it
  })

  it('escalates to a stronger tone after several days', () => {
    render(
      <BackupRiskBanner
        risk={{ level: 'danger', atRiskCount: 31, atRiskDays: 5, atRiskSince: '2026-07-11T08:00:00Z' }}
      />,
    )
    const text = screen.getByRole('status').textContent ?? ''
    expect(text).toContain('31')
    expect(text).toMatch(/QUE sur ce poste/)
  })
})
