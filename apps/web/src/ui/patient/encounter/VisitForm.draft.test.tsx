// @vitest-environment jsdom
/**
 * A consultation being typed survives a power cut, a closed tab or a flat battery.
 *
 * The form is real except its renderer, stubbed to one input so the test can type; persistence is
 * real (a sealed repository), because what is asserted is what reached the workstation's store.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { encounterObservations } from '@/repo/clinical'
import { findFormResponse } from '@/repo/formResponse'
import { measuresForm, openVisit, type OpenVisit } from '@/test/openVisit'

vi.mock('@/forms/FormRenderer', () => ({
  FormRenderer: ({
    answers,
    onChange,
  }: {
    answers: Record<string, unknown>
    onChange: (linkId: string, value: unknown) => void
  }) => (
    <input
      aria-label="poids"
      value={typeof answers.poids === 'number' ? String(answers.poids) : ''}
      onChange={(e) => onChange('poids', Number(e.target.value))}
    />
  ),
}))
vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const FORM = measuresForm([{ linkId: 'poids', type: 'field', conceptCode: 'poids' }])

let visit: OpenVisit

beforeEach(async () => {
  visit = await openVisit(FORM)
})

describe('VisitForm — the draft of a consultation being typed (CSL-03 / SA-01)', () => {
  it('keeps what is typed without any save, and says when', async () => {
    visit.show()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '63' } })
    await waitFor(async () => {
      const draft = await findFormResponse(visit.db, visit.repos, visit.encounter.id, FORM.code)
      expect(draft?.answers).toEqual({ poids: 63 })
    })
    expect(await screen.findByText(/Brouillon enregistré sur ce poste à/)).toBeInTheDocument()
    // A draft is not a fact: nothing enters the record until the clinician saves.
    expect(await encounterObservations(visit.db, visit.repos, visit.encounter.id)).toEqual([])
  })

  /** VisitForm's DRAFT_DELAY_MS: a write that lands sooner was not the pause's timer. */
  const DRAFT_DELAY_MS = 800

  /** Milliseconds until the draft holding `value` is in the store. */
  async function msUntilDraftHolds(value: number): Promise<number> {
    const started = Date.now()
    await waitFor(async () => {
      expect(
        (await findFormResponse(visit.db, visit.repos, visit.encounter.id, FORM.code))?.answers,
      ).toEqual({
        poids: value,
      })
    })
    return Date.now() - started
  }

  it('writes at once when the form is left, before the pause has elapsed', async () => {
    const view = visit.show()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '64' } })
    view.unmount()
    expect(await msUntilDraftHolds(64)).toBeLessThan(DRAFT_DELAY_MS)
  })

  it('writes at once when the page goes away — a closed tab, a phone put to sleep', async () => {
    visit.show()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '66' } })
    window.dispatchEvent(new Event('pagehide'))
    expect(await msUntilDraftHolds(66)).toBeLessThan(DRAFT_DELAY_MS)
  })

  it('shows what was typed last when it is reopened before the draft is written', async () => {
    const first = visit.show()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '65' } })
    first.unmount()

    visit.show()
    expect(await screen.findByLabelText('poids')).toHaveValue('65')
  })

  it('reopens the consultation exactly where it was left', async () => {
    const first = visit.show()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '65' } })
    first.unmount()
    await waitFor(async () => {
      expect(
        (await findFormResponse(visit.db, visit.repos, visit.encounter.id, FORM.code))?.answers,
      ).toEqual({
        poids: 65,
      })
    })

    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('65'))
    expect(screen.getByText(/Saisie reprise là où elle s’était arrêtée/)).toBeInTheDocument()
  })
})
