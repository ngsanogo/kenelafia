// @vitest-environment jsdom
/**
 * The band above the visit grows when the patient's allergies and problems are read. A field opened
 * before that is written in without them in view, and the page then moves under it: a scroll closes
 * an open list of answers and empties what was typed in it.
 */
import { expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import * as allergiesRepo from '@/repo/allergies'
import { S } from '@/i18n'
import { measuresForm, openVisit } from '@/test/openVisit'

vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))

const FORM = measuresForm([{ linkId: 'poids', type: 'field', conceptCode: 'poids' }])

it('opens no field before the band shows the allergies', async () => {
  const visit = await openVisit(FORM)
  await allergiesRepo.recordAllergy(
    visit.db,
    visit.repos,
    { patientId: visit.patient.id, allergenCode: 'PENICILLINE' },
    visit.ctx,
  )
  const read = allergiesRepo.listActivePatientAllergies
  let answer = () => {}
  const late = new Promise<void>((resolve) => (answer = resolve))
  vi.spyOn(allergiesRepo, 'listActivePatientAllergies').mockImplementation(async (...args) => {
    await late
    return read(...args)
  })
  visit.show()
  // Everything else the form waits for has been read by then.
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(screen.queryByRole('textbox', { name: /Poids/ })).toBeNull()

  answer()
  await screen.findByRole('textbox', { name: /Poids/ })
  const band = screen.getByRole('region', { name: S.patient.identityBand })
  expect(within(band).getByText('Pénicilline')).toBeInTheDocument()
})
