// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { CHART_ACCESS_REQUEST_REASON_MAX, type SharedRecord } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { SharedRecordPanel } from './SharedRecordPanel'

const opened: SharedRecord = {
  clinicianLinked: true,
  patientLinked: true,
  request: null,
  establishments: [
    {
      siteId: 'cabinet',
      siteName: 'Cabinet Nord',
      patientId: 'pat',
      grantExpiresAt: '2026-10-17T12:00:00.000Z',
      facts: [
        {
          kind: 'condition',
          entityId: 'c1',
          at: '2026-03-01T09:10:00.000Z',
          title: 'Paludisme',
          detail: '',
          sensitive: false,
          status: 'active',
        },
      ],
    },
  ],
}

const nothingYet: SharedRecord = {
  clinicianLinked: true,
  patientLinked: true,
  establishments: [],
  request: null,
}

function press(name: string | RegExp): void {
  const button = screen.getByRole('button', { name })
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

describe('SharedRecordPanel', () => {
  afterEach(() => cleanup())

  it('shows the other establishment the patient opened', async () => {
    render(<SharedRecordPanel load={async () => opened} />)
    expect(await screen.findByText('Cabinet Nord')).toBeInTheDocument()
    expect(screen.getByText('Paludisme')).toBeInTheDocument()
    expect(screen.getByText(/Accès jusqu’au/)).toBeInTheDocument()
  })

  it('says the grant lasts until the patient revokes when there is no end date', async () => {
    render(
      <SharedRecordPanel
        load={async () => ({
          ...opened,
          establishments: [{ ...opened.establishments[0], grantExpiresAt: null }],
        })}
      />,
    )
    expect(await screen.findByText('Accès jusqu’à ce que le patient le retire.')).toBeInTheDocument()
  })

  it('says so when the patient has not opened anything else', async () => {
    render(<SharedRecordPanel load={async () => nothingYet} />)
    expect(
      await screen.findByText('Ce patient ne vous a pas ouvert d’autre établissement.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.ecosystem.sharedAsk })).not.toBeInTheDocument()
  })

  it('lets the clinician ask with a reason, then shows the request as pending', async () => {
    let state: SharedRecord = nothingYet
    const ask = vi.fn(async () => {
      state = { ...nothingYet, request: { status: 'pending', at: '2026-10-04T10:00:00.000Z' } }
      return state.request
    })
    render(<SharedRecordPanel load={async () => state} ask={ask} />)
    await screen.findByText('Ce patient ne vous a pas ouvert d’autre établissement.')
    fireEvent.change(screen.getByLabelText(/Motif/), { target: { value: 'Second avis' } })
    press(S.ecosystem.sharedAsk)
    expect(await screen.findByText(/Demande envoyée le/)).toBeInTheDocument()
    expect(ask).toHaveBeenCalledWith('Second avis')
    expect(screen.queryByRole('button', { name: S.ecosystem.sharedAsk })).not.toBeInTheDocument()
  })

  it('caps the motive at the contract length and counts what is typed', async () => {
    render(
      <SharedRecordPanel
        load={async () => nothingYet}
        ask={async () => ({ status: 'pending', at: '' })}
      />,
    )
    await screen.findByText('Ce patient ne vous a pas ouvert d’autre établissement.')
    const field = screen.getByLabelText(/Motif/)
    expect(field).toHaveAttribute('maxLength', String(CHART_ACCESS_REQUEST_REASON_MAX))
    fireEvent.change(field, { target: { value: 'Second avis' } })
    expect(
      screen.getByText(
        fmt(S.ecosystem.sharedAskReasonCount, { n: 11, max: CHART_ACCESS_REQUEST_REASON_MAX }),
      ),
    ).toBeInTheDocument()
  })

  it('offers to ask again after a decline', async () => {
    render(
      <SharedRecordPanel
        load={async () => ({
          ...nothingYet,
          request: { status: 'declined', at: '2026-10-04T10:00:00.000Z' },
        })}
        ask={async () => ({ status: 'pending', at: '' })}
      />,
    )
    expect(await screen.findByText(/Le patient a refusé le/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.ecosystem.sharedAsk })).toBeInTheDocument()
  })

  it('does not ask on behalf of a clinician whose account is not linked', async () => {
    render(
      <SharedRecordPanel
        load={async () => ({ ...nothingYet, clinicianLinked: false, patientLinked: false })}
        ask={async () => ({ status: 'pending', at: '' })}
      />,
    )
    await screen.findByText(/n’est pas rattaché à votre compte unique/)
    expect(screen.queryByRole('button', { name: /Demander au patient/ })).not.toBeInTheDocument()
  })
})
