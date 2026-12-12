// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { ConfirmProvider } from '@/ui/common/ConfirmDialog'
import type { MatchScore } from '@kenelafia/domain/patientMatch'
import type { Patient } from '@kenelafia/domain/entities'
import { MergePatientPanel } from './MergePatientPanel'
import { mergeDisagreements } from './mergeDisagreements'

const merge = vi.hoisted(() => vi.fn())
vi.mock('@/repo/patients', () => ({ mergePatients: merge }))

const form = (over: Partial<Patient> = {}): Patient =>
  ({
    id: 'p-kept',
    readableId: 'CSK-1',
    family: 'Traoré',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1990-03-15',
    birthDatePrecision: 'day',
    ...over,
  }) as Patient

const duplicateOf = (over: Partial<Patient> = {}) => form({ id: 'p-dup', readableId: 'CSK-2', ...over })

const session = {
  user: { name: 'Dr Admin', role: 'ItAdmin' },
  ctx: { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' },
} as unknown as Session

const MATCH: MatchScore = {
  score: 65,
  level: 'likely',
  reasons: ['identicalFamily', 'differentGiven', 'sameBirthDate'],
}

function open(kept: Patient, duplicate: Patient) {
  const onMerged = vi.fn()
  const byId: Record<string, Patient> = { [kept.id]: kept, [duplicate.id]: duplicate }
  const rt = {
    db: {},
    repos: { patients: { get: (id: string) => Promise.resolve(byId[id]) } },
    patientIndex: {
      findDuplicates: () => [{ patient: duplicate, match: MATCH }],
      apply: vi.fn(),
    },
  } as unknown as AppRuntime
  render(
    <ConfirmProvider>
      <MergePatientPanel rt={rt} session={session} patient={kept} onMerged={onMerged} />
    </ConfirmProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: S.patient.mergeInto }))
  return onMerged
}

afterEach(() => {
  cleanup()
  merge.mockReset()
})

describe('MergePatientPanel', () => {
  it('says on what the two records resemble each other, and on what they do not', () => {
    open(form(), duplicateOf())

    const { identicalFamily, differentGiven, sameBirthDate } = S.patient.matchReasons
    expect(screen.getByRole('listitem')).toHaveTextContent(
      `${S.patient.dupScoreLikely}— ${identicalFamily}, ${differentGiven}, ${sameBirthDate}`,
    )
  })

  it('names both records and merges nothing until the person agrees', async () => {
    merge.mockResolvedValue(duplicateOf())
    const onMerged = open(form(), duplicateOf())

    const dialog = await screen.findByRole('dialog', { name: S.patient.mergeConfirmTitle })
    expect(dialog).toHaveTextContent('Traoré Awa (CSK-2) sera relié à Traoré Awa (CSK-1)')
    expect(dialog).not.toHaveTextContent(S.patient.mergeDisagreement)
    expect(merge).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: S.patient.mergeConfirmAction }))
    await waitFor(() => expect(onMerged).toHaveBeenCalledOnce())
    expect(merge.mock.calls[0].slice(2, 4)).toEqual(['p-kept', 'p-dup'])
  })

  it('leaves both records alone when the person gives up, and can ask again', async () => {
    const onMerged = open(form(), duplicateOf())
    const dialog = await screen.findByRole('dialog')

    fireEvent.click(within(dialog).getByRole('button', { name: S.common.cancel }))

    await waitFor(() => expect(screen.getByRole('button', { name: S.patient.mergeInto })).toBeEnabled())
    expect(merge).not.toHaveBeenCalled()
    expect(onMerged).not.toHaveBeenCalled()
  })

  it('shows where the two forms contradict each other', async () => {
    open(form({ bloodGroup: 'O' }), duplicateOf({ bloodGroup: 'A' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(S.patient.mergeDisagreement)
    expect(dialog).toHaveTextContent('Groupe sanguin : O. L’autre fiche dit : A.')
  })
})

describe('mergeDisagreements', () => {
  const fields = (kept: Partial<Patient>, other: Partial<Patient>) =>
    mergeDisagreements(form(kept), duplicateOf(other), 'XOF').map((d) => d.field)

  it('finds none between two forms that say the same, or where one is silent', () => {
    expect(fields({}, {})).toEqual([])
    expect(
      fields(
        { phone: '76 00 11 22', bloodGroup: 'unknown', rhesus: 'positive' },
        { phone: '76001122', bloodGroup: 'A', gender: 'unknown' },
      ),
    ).toEqual([])
  })

  it('names each field they answer differently', () => {
    expect(
      fields(
        { gender: 'female', bloodGroup: 'O', rhesus: 'positive', phone: '76001122' },
        {
          gender: 'male',
          birthDate: '1991-03-15',
          bloodGroup: 'A',
          rhesus: 'negative',
          phone: '66001122',
        },
      ),
    ).toEqual([
      S.patient.gender,
      S.patient.birthDate,
      S.patient.bloodGroup,
      S.patient.rhesus,
      S.patient.phone,
    ])
  })

  it('names another surname or given name, not another way of writing it', () => {
    expect(fields({ given: ['Adama'] }, { family: 'Diarra' })).toEqual([
      S.patient.family,
      S.patient.given,
    ])
    expect(fields({ given: ['Jumeau 1'] }, { given: ['Jumeau 2'] })).toEqual([S.patient.given])
    expect(fields({}, { family: 'TRAORE', given: ['awa'] })).toEqual([])
  })

  it('names another person to call, or another cover: the merge keeps one of the two', () => {
    expect(
      fields(
        {
          emergencyContactName: 'Fatou',
          trustedPersonName: 'Awa',
          coverage: { type: 'self-pay' },
        },
        {
          emergencyContactName: 'Issa',
          trustedPersonName: 'Awa',
          coverage: { type: 'amo', payer: 'CANAM' },
        },
      ),
    ).toEqual([S.patient.emergencyContact, S.patient.coverage])
  })

  it('says a death noted on one form alone, whichever it is: nothing carries it over', () => {
    expect(mergeDisagreements(form(), duplicateOf({ deceasedBoolean: true }), 'XOF')).toEqual([
      { field: S.patient.deceased, kept: 'Non', other: 'Oui' },
    ])
    expect(fields({ deceasedBoolean: true }, { deceasedBoolean: false })).toEqual([S.patient.deceased])
  })
})
