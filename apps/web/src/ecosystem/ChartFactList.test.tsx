// @vitest-environment jsdom
/**
 * Chart facts: formatted day (not raw ISO); timed grant end includes time (not day-only).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { EstablishmentRecord } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatTime } from '@/ui/agenda/agendaFormat'
import { ChartFactList } from './ChartFactList'

const at = new Date(2026, 9, 3, 0, 30, 0).toISOString()
const expiresAt = new Date(2026, 9, 4, 9, 15, 0).toISOString()

function place(over: Partial<EstablishmentRecord> = {}): EstablishmentRecord {
  return {
    siteId: 'site-1',
    siteName: 'Cabinet Nord',
    patientId: 'p1',
    facts: [
      {
        kind: 'prescription',
        entityId: 'rx-old',
        at,
        title: 'Paracétamol',
        detail: '',
        sensitive: false,
        status: 'superseded',
      },
    ],
    ...over,
  }
}

afterEach(() => cleanup())

describe('ChartFactList', () => {
  it('shows the day of a fact in words, on the workstation day, never as an ISO cut', () => {
    render(<ChartFactList establishments={[place()]} showSensitive />)
    expect(screen.getByText(new RegExp(formatRecordedDate(at)))).toBeInTheDocument()
    expect(screen.queryByText(new RegExp(at.slice(0, 10)))).toBeNull()
  })

  it('names a replaced prescription as replaced', () => {
    render(<ChartFactList establishments={[place()]} showSensitive />)
    expect(screen.getByText(new RegExp(S.ecosystem.status.superseded))).toBeInTheDocument()
    expect(screen.queryByText(new RegExp(S.ecosystem.status.active))).toBeNull()
  })

  it('names every medicine of a prescription, and says whether its course still runs', () => {
    const medicines = [
      {
        label: 'Amoxicilline 500 mg',
        dosage: '1 gélule',
        frequency: '3 fois par jour',
        durationDays: 7,
      },
      { label: 'Paracétamol 1 g', dosage: '1 comprimé', durationDays: 3, asNeeded: true },
    ]
    const prescribed = (prescribedAt: string, status: string) =>
      place({
        facts: [
          {
            kind: 'prescription',
            entityId: 'rx',
            at: prescribedAt,
            title: '',
            detail: '',
            sensitive: false,
            status,
            medicines,
          },
        ],
      })
    const { rerender } = render(
      <ChartFactList
        establishments={[prescribed(new Date().toISOString(), 'completed')]}
        showSensitive
      />,
    )
    const [prescription, ...lines] = screen.getAllByRole('listitem')
    expect(lines.map((l) => l.textContent)).toEqual([
      'Amoxicilline 500 mg1 gélule3 fois par jour · 7 j',
      'Paracétamol 1 g1 comprimé3 j · si besoin',
    ])
    expect(prescription).toHaveTextContent(
      `${S.ecosystem.kinds.prescription} · ${S.prescription.statusActive}`,
    )

    rerender(
      <ChartFactList
        establishments={[prescribed('2020-01-01T09:00:00.000Z', 'active')]}
        showSensitive
      />,
    )
    expect(screen.getByText(new RegExp(S.prescription.statusEnded))).toBeInTheDocument()
  })

  it('shows the allergies ahead of the acts, and what each is worth', () => {
    const allergy = (entityId: string, title: string, detail: string, status: string) =>
      ({ kind: 'allergy', entityId, at, title, detail, status, sensitive: false }) as const
    const [act] = place().facts
    render(
      <ChartFactList
        establishments={[
          place({
            facts: [
              act,
              allergy('a', 'Pénicilline', 'urticaire', 'active'),
              allergy('b', 'Iode', '', 'free-text'),
            ],
          }),
        ]}
        showSensitive={false}
      />,
    )
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Pénicilline, urticaire',
      `Iode · ${S.ecosystem.allergyStatus['free-text']}`,
      expect.stringContaining('Paracétamol'),
    ])
  })

  it('claims no absence of allergies when it was sent none', () => {
    render(<ChartFactList establishments={[place()]} showSensitive={false} />)
    expect(screen.queryByText(S.ecosystem.allergies)).toBeNull()
  })

  it('gives the end of a timed grant with its time', () => {
    render(
      <ChartFactList establishments={[place({ grantExpiresAt: expiresAt })]} showSensitive={false} />,
    )
    expect(
      screen.getByText(
        fmt(S.ecosystem.sharedGrantedUntil, {
          date: formatRecordedDate(expiresAt),
          time: formatTime(expiresAt),
        }),
      ),
    ).toBeInTheDocument()
  })
})
