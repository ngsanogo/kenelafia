// @vitest-environment jsdom
/**
 * Two people on one visit: what a colleague records while the form is open must survive a save that
 * did not touch it. The form is real except its renderer, stubbed to two inputs; persistence is
 * real (a sealed repository).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { WriteContext } from '@/repo/repository'
import { encounterObservations } from '@/repo/clinical'
import { findFormResponse, saveFilledForm, saveFormDraft } from '@/repo/formResponse'
import { answeredConcepts, enteredAnswers, evaluateForm } from '@/forms/engine'
import { derivationProvenance } from '@/clinical/derivation'
import { BMI_EXPRESSION } from '@/clinical/derivationExpressions'
import { S, fmt } from '@/i18n'
import { measuresForm, openVisit, type OpenVisit } from '@/test/openVisit'

vi.mock('@/forms/FormRenderer', () => ({
  FormRenderer: ({
    answers,
    onChange,
  }: {
    answers: Record<string, unknown>
    onChange: (linkId: string, value: unknown) => void
  }) => (
    <>
      {['poids', 'taille'].map((field) => (
        <input
          key={field}
          aria-label={field}
          value={typeof answers[field] === 'number' ? String(answers[field]) : ''}
          onChange={(e) => onChange(field, e.target.value === '' ? undefined : Number(e.target.value))}
        />
      ))}
    </>
  ),
}))
vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const FORM = measuresForm([
  { linkId: 'poids', type: 'field', conceptCode: 'poids' },
  { linkId: 'taille', type: 'field', conceptCode: 'taille' },
  {
    linkId: 'imc',
    type: 'field',
    conceptCode: 'imc',
    calculatedExpression: BMI_EXPRESSION,
  },
  {
    linkId: 'temperature',
    type: 'field',
    conceptCode: 'temperature',
    enableWhen: "$reponse['taille'] > 100",
  },
])

let visit: OpenVisit

beforeEach(async () => {
  visit = await openVisit(FORM)
})

afterEach(async () => {
  cleanup()
  await visit.close()
})

/** What a colleague does on another workstation, once it has reached this one. */
const colleague: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-2',
  userId: 'user-2',
  role: 'ItAdmin',
}

async function colleagueSaves(values: Record<string, unknown>) {
  const state = evaluateForm(FORM, values, { today: '2026-04-01' })
  await saveFilledForm(
    visit.db,
    visit.repos,
    {
      formDef: FORM,
      patientId: visit.patient.id,
      encounterId: visit.encounter.id,
      answers: enteredAnswers(FORM, state),
      answered: answeredConcepts(FORM, state),
      effectiveDateTime: '2026-04-01',
      derivationProvenance,
      status: 'in-progress',
    },
    colleague,
  )
}

async function recorded(): Promise<Record<string, unknown>> {
  const obs = await encounterObservations(visit.db, visit.repos, visit.encounter.id)
  return Object.fromEntries(obs.map((o) => [o.conceptCode, o.value]))
}

const type = (field: string, value: string) =>
  fireEvent.change(screen.getByLabelText(field), { target: { value } })
const pressSave = () => fireEvent.click(screen.getByRole('button', { name: S.common.save }))
/** A save that found a colleague's values shows them first: the person checks, then saves. */
async function saveAfterChecking() {
  pressSave()
  await screen.findByText(/modifiée ailleurs/)
  pressSave()
  await screen.findByText(/Consultation enregistrée à/)
}

describe('VisitForm — a colleague records on the same visit while the form is open', () => {
  it('keeps a value the form had never shown', async () => {
    visit.show()
    await screen.findByLabelText('poids')
    await colleagueSaves({ taille: 161 })
    type('poids', '63')
    await saveAfterChecking()

    expect(await recorded()).toMatchObject({ poids: 63, taille: 161 })
  })

  it('shows their values before saving, and recomputes what depends on them', async () => {
    await colleagueSaves({ poids: 60 })
    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('60'))
    await colleagueSaves({ poids: 62 })
    type('taille', '160')
    pressSave()
    await screen.findByText(/modifiée ailleurs/)

    expect(screen.getByLabelText('poids')).toHaveValue('62')
    expect(await recorded(), 'nothing is saved before it is checked').not.toHaveProperty('taille')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)
    const imc = evaluateForm(FORM, { poids: 62, taille: 160 }, { today: '2026-04-01' }).values.imc
    expect(imc).toEqual(expect.any(Number))
    expect(await recorded()).toEqual({ poids: 62, taille: 160, imc })
  })

  it('computes again when the person puts back the value they had', async () => {
    await colleagueSaves({ poids: 60, taille: 160 })
    const before = (await recorded()).imc
    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('60'))
    await colleagueSaves({ poids: 62, taille: 160 })
    expect((await recorded()).imc, 'witness: it followed the new weight').not.toEqual(before)
    pressSave()
    // It names what to check, not what is computed from it.
    await screen.findByText(fmt(S.encounter.changedElsewhere, { fields: 'Poids' }))
    type('poids', '60')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)

    expect(await recorded()).toEqual({ poids: 60, taille: 160, imc: before })
  })

  it('keeps what the person changed themselves', async () => {
    await colleagueSaves({ poids: 60 })
    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('60'))
    await colleagueSaves({ poids: 62 })
    type('poids', '65')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)

    expect(await recorded()).toMatchObject({ poids: 65 })
  })

  it('never erases a value the person has not seen; erasing it once shown works', async () => {
    await colleagueSaves({ poids: 60 })
    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('60'))
    await colleagueSaves({ poids: 62 })
    type('poids', '')
    pressSave()
    await screen.findByText(/modifiée ailleurs/)
    expect(screen.getByLabelText('poids')).toHaveValue('62')

    type('poids', '')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)
    expect(await recorded()).not.toHaveProperty('poids')
  })

  it('lets the person erase at once a value shown over a resumed draft', async () => {
    await colleagueSaves({ poids: 60 })
    await saveFormDraft(
      visit.db,
      visit.repos,
      {
        formDef: FORM,
        patientId: visit.patient.id,
        encounterId: visit.encounter.id,
        answers: { poids: 61 },
      },
      visit.ctx,
    )
    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('61'))
    await colleagueSaves({ poids: 62 })
    pressSave()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('62'))

    type('poids', '')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)
    expect(await recorded()).not.toHaveProperty('poids')
  })

  it('neither stops for a value this form hides, nor erases it', async () => {
    visit.show()
    await screen.findByLabelText('poids')
    await colleagueSaves({ taille: 160, temperature: 38 })
    expect(await recorded(), 'witness: it is recorded').toMatchObject({ temperature: 38 })
    type('taille', '90')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)

    expect(await recorded()).toEqual({ taille: 90, temperature: 38 })
  })

  it('still erases, and saves at once, when nobody else changed anything', async () => {
    await colleagueSaves({ poids: 60, taille: 160 })
    visit.show()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('60'))
    type('taille', '')
    pressSave()
    await screen.findByText(/Consultation enregistrée à/)
    expect(await recorded()).toEqual({ poids: 60 })
  })

  it('lets the person undo their own saved value in the same form', async () => {
    // A busy computer: every read of the visit's observations takes a while, so the first save is
    // still running once its observation is written.
    const hydrate = visit.repos.observations.hydrateRows.bind(visit.repos.observations)
    visit.repos.observations.hydrateRows = async (rows) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return hydrate(rows)
    }
    visit.show()
    await screen.findByLabelText('poids')
    type('poids', '63')
    pressSave()
    // The button stays disabled until the save has finished, after its observation is written.
    await screen.findByText(/Consultation enregistrée à/)
    expect(await recorded()).toEqual({ poids: 63 })
    type('poids', '')
    pressSave()
    await waitFor(async () => expect(await recorded()).toEqual({}))
  })

  it('keeps a colleague’s unsaved answers when this form’s draft is written', async () => {
    visit.show()
    await screen.findByLabelText('poids')
    await saveFormDraft(
      visit.db,
      visit.repos,
      {
        formDef: FORM,
        patientId: visit.patient.id,
        encounterId: visit.encounter.id,
        answers: { taille: 161 },
      },
      colleague,
    )
    const answers = async () =>
      (await findFormResponse(visit.db, visit.repos, visit.encounter.id, FORM.code))?.answers
    type('poids', '63')
    await waitFor(async () => expect(await answers()).toEqual({ poids: 63, taille: 161 }))
    type('poids', '64')
    await waitFor(async () => expect(await answers()).toEqual({ poids: 64, taille: 161 }))
  })
})
