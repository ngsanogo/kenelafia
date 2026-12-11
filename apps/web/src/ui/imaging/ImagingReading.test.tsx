// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { ImagingReading } from './ImagingReading'

afterEach(cleanup)

const signature = {
  signatoryId: 'physician-1',
  signatoryName: 'Dr Lecteur',
  signatoryRole: 'Physician' as const,
  signedAt: '2026-12-10T08:00:00.000Z',
  contentHash: 'b'.repeat(64),
}
const reported = {
  id: 'o1',
  kind: 'ImagingOrder',
  patientId: 'p1',
  orderedAt: '2026-12-09T08:00:00.000Z',
  status: 'reported',
  modality: 'ultrasound',
  indication: 'Douleur',
  practitionerId: 'nurse-1',
  reportConclusion: 'Normal',
  reportSignature: signature,
} as ImagingOrder

describe('ImagingReading', () => {
  it('says a report is not read yet and records the reading', async () => {
    const onAcknowledge = vi.fn().mockResolvedValue(undefined)
    render(<ImagingReading order={reported} onAcknowledge={onAcknowledge} />)
    expect(screen.getByText(S.imaging.toRead.awaiting)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.imaging.toRead.acknowledge }))
    await waitFor(() => expect(onAcknowledge).toHaveBeenCalledWith(reported))
  })

  it('offers no button to someone who may not record a reading', () => {
    render(<ImagingReading order={reported} />)
    expect(screen.getByText(S.imaging.toRead.awaiting)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('names who read the signed version shown', () => {
    const at = '2026-12-10T09:30:00.000Z'
    const read = {
      ...reported,
      reportAcknowledgement: {
        userId: 'nurse-2',
        userName: 'Inf. Collègue',
        at,
        contentHash: signature.contentHash,
      },
    }
    render(<ImagingReading order={read} onAcknowledge={vi.fn()} />)
    expect(
      screen.getByText(
        fmt(S.imaging.toRead.acknowledged, { name: 'Inf. Collègue', date: formatRecordedDay(at) }),
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('takes a reading of an older signed version for no reading', () => {
    const stale = {
      ...reported,
      reportAcknowledgement: {
        userId: 'nurse-1',
        userName: 'Inf. Exemple',
        at: '2026-12-10T09:30:00.000Z',
        contentHash: 'c'.repeat(64),
      },
    }
    render(<ImagingReading order={stale} onAcknowledge={vi.fn()} />)
    expect(screen.getByText(S.imaging.toRead.awaiting)).toBeInTheDocument()
  })

  it('says nothing under a report its own prescriber signed', () => {
    const own = { ...reported, practitionerId: 'physician-1' }
    const { container } = render(<ImagingReading order={own} onAcknowledge={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the refusal when the reading cannot be recorded', async () => {
    const refused = Object.assign(new Error('no'), { code: 'IMAGING_REPORT_NOT_SIGNED' })
    render(<ImagingReading order={reported} onAcknowledge={vi.fn().mockRejectedValue(refused)} />)
    fireEvent.click(screen.getByRole('button', { name: S.imaging.toRead.acknowledge }))
    expect(await screen.findByRole('alert')).toHaveTextContent(S.imaging.toRead.notSigned)
  })
})
