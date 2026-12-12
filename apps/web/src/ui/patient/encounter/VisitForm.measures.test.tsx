// @vitest-environment jsdom
/**
 * A measure the form could not read is in no answer: a save that went on would finish the visit
 * without it, while it is still written on the screen. The renderer is the real one.
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { encounterObservations } from '@/repo/clinical'
import { S } from '@/i18n'
import { measuresForm, openVisit } from '@/test/openVisit'

vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))

const FORM = measuresForm([{ linkId: 'poids', type: 'field', conceptCode: 'poids' }])

describe('VisitForm — a measure that cannot be read', () => {
  it('holds the save back until it is corrected, then records what was typed', async () => {
    const visit = await openVisit(FORM)
    visit.show()
    const weight = await screen.findByRole('textbox', { name: /Poids/ })
    fireEvent.change(weight, { target: { value: '63.500' } })
    fireEvent.blur(weight)
    expect(screen.getByText(S.common.numberUnread)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    expect(weight).toHaveFocus()
    expect(await encounterObservations(visit.db, visit.repos, visit.encounter.id)).toEqual([])

    fireEvent.change(weight, { target: { value: '63.5' } })
    fireEvent.blur(weight)
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(async () => {
      const recorded = await encounterObservations(visit.db, visit.repos, visit.encounter.id)
      expect(recorded.map((o) => o.value)).toEqual([63.5])
    })
  })
})
