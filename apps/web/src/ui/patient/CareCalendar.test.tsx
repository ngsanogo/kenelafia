// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { CareCalendar } from './CareCalendar'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { CareMilestone } from '@/clinical/careCalendar'
import { S } from '@/i18n'

const late: CareMilestone = {
  code: 'CPN1',
  frLabel: 'CPN 1',
  date: '2026-01-10',
  saTarget: 16,
  kind: 'cpn',
  done: false,
}

describe('CareCalendar', () => {
  it('shows a readable date and marks a missed visit against the workstation day', () => {
    render(<CareCalendar milestones={[late]} today="2026-02-01" />)
    const row = screen.getByText('CPN 1').closest('tr')!
    const shown = row.textContent?.replace(/\s/g, ' ') ?? ''
    expect(shown).toContain(formatRecordedDay('2026-01-10').replace(/\s/g, ' '))
    expect(shown).not.toContain('2026-01-10')
    // Missed is said in a word on the step's own line, not by a tint alone.
    expect(within(row).getByText(S.pregnancy.careStatusOverdue)).toBeInTheDocument()
  })

  it('does not mark a visit overdue when that day is still today', () => {
    render(<CareCalendar milestones={[{ ...late, date: '2026-02-01' }]} today="2026-02-01" />)
    const row = screen.getByText('CPN 1').closest('tr')!
    expect(within(row).queryByText(S.pregnancy.careStatusOverdue)).toBeNull()
    expect(within(row).getByText(S.pregnancy.careStatusUpcoming)).toBeInTheDocument()
  })

  it('says a step is done once its visit is recorded', () => {
    render(<CareCalendar milestones={[{ ...late, done: true }]} today="2026-02-01" />)
    const row = screen.getByText('CPN 1').closest('tr')!
    expect(within(row).getByText(S.pregnancy.careStatusDone)).toBeInTheDocument()
  })
})
