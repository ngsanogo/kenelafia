// @vitest-environment jsdom
/**
 * Recalls by text message from the worklist: the antenatal and vaccination lines offer
 * one, the server answers for each patient, and a patient texted shows as such — on this station
 * and, through the contact attempt, on every other one. Who is due is the worklist's own
 * computation (`repo/worklist.test.ts`); here it hands two lines over, and the server is a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import type { RecallResult } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories } from '@/repo/repositories'

const loadWorklistData = vi.hoisted(() => vi.fn())
vi.mock('@/repo/worklist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/worklist')>()),
  loadWorklistData,
}))

import { WorklistPanel } from './WorklistPanel'

const MOTHER = '11111111-1111-4111-8111-111111111111'
const CHILD = '22222222-2222-4222-8222-222222222222'
const ENROLMENT = '33333333-3333-4333-8333-333333333333'

function sessionAs(role: 'Nurse'): Session {
  return {
    user: { role, id: 'u1', username: 'desk', name: 'Desk' },
    ctx: { role, userId: 'u1', siteId: 's1', deviceId: 'd1' },
    permissionOverrides: undefined,
  } as unknown as Session
}

let counter = 0
let db: KenelafiaDB
let rt: AppRuntime

beforeEach(async () => {
  db = openDb(`test-worklist-recalls-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  rt = {
    db,
    repos: makeRepositories(db, keys),
    patientIndex: { remindersExcludedIds: () => new Set<string>(), all: () => [] },
  } as unknown as AppRuntime
  loadWorklistData.mockResolvedValue({
    overdue: [],
    toConfirm: [],
    unpaid: [],
    lost: [
      {
        patientId: MOTHER,
        enrollmentId: ENROLMENT,
        programId: 'cpn',
        programLabel: 'CPN',
        since: '2026-08-01',
      },
    ],
    epi: [
      {
        patientId: CHILD,
        overdueCount: 1,
        oldest: {
          vaccineCode: 'PENTA',
          label: 'Pentavalent',
          doseNumber: 2,
          contactLabel: '10 semaines',
          dueDate: '2026-09-01',
          overdue: true,
        },
      },
    ],
    contacted: new Set<string>(),
  })
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  db.close()
  await Dexie.delete(db.name)
})

/** The server: the outcome it gives each patient it is asked about; and what it was asked. */
function server(outcomes: Record<string, RecallResult['outcome']>) {
  const asked: { recalls: { patientId: string; dueCode: string }[] }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as (typeof asked)[number]
      asked.push(body)
      const results = body.recalls.map((item) => ({ ...item, outcome: outcomes[item.patientId] }))
      return new Response(JSON.stringify({ results }), { status: 200 })
    }),
  )
  return asked
}

function renderPanel(session: Session, recallsBySms = true) {
  render(
    <WorklistPanel
      rt={rt}
      session={session}
      agenda={false}
      billing={false}
      recallsBySms={recallsBySms}
      onOpenPatient={vi.fn()}
    />,
  )
}

describe('recalls by text message from the worklist', () => {
  it('texts one patient, says so on the line, and keeps saying so once reloaded', async () => {
    const asked = server({ [MOTHER]: 'planned' })
    renderPanel(sessionAs('Nurse'))

    const buttons = await screen.findAllByRole('button', { name: S.worklist.recallSms })
    expect(buttons).toHaveLength(2)
    expect(screen.getByText(S.worklist.smsHint)).toBeInTheDocument()
    fireEvent.click(buttons[0])

    expect(await screen.findByText(S.worklist.recallSent)).toBeInTheDocument()
    expect(asked).toEqual([{ recalls: [{ patientId: MOTHER, dueCode: `cpn:${ENROLMENT}` }] }])
    // The attempt is in the local journal: a fresh screen still shows the line as texted.
    cleanup()
    loadWorklistData.mockResolvedValueOnce({
      overdue: [],
      toConfirm: [],
      unpaid: [],
      lost: [
        {
          patientId: MOTHER,
          enrollmentId: ENROLMENT,
          programId: 'cpn',
          programLabel: 'CPN',
          since: '2026-08-01',
        },
      ],
      epi: [
        {
          patientId: CHILD,
          overdueCount: 1,
          oldest: {
            vaccineCode: 'PENTA',
            label: 'Pentavalent',
            doseNumber: 2,
            contactLabel: '10 semaines',
            dueDate: '2026-09-01',
            overdue: true,
          },
        },
      ],
      contacted: new Set([`${MOTHER}|cpn:${ENROLMENT}`]),
    })
    renderPanel(sessionAs('Nurse'))
    expect(await screen.findByText(S.worklist.recallSent)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: S.worklist.recallSms })).toHaveLength(1)
  })

  it('says why a patient was not texted', async () => {
    server({ [CHILD]: 'no_consent' })
    renderPanel(sessionAs('Nurse'))

    const buttons = await screen.findAllByRole('button', { name: S.worklist.recallSms })
    fireEvent.click(buttons[1])

    expect(await screen.findByText(S.worklist.recallOutcome.no_consent)).toBeInTheDocument()
    expect(await rt.repos.contactAttempts.listActive()).toEqual([])
  })

  it('says when a woman lost to follow-up was last seen, not when the desk noticed', async () => {
    loadWorklistData.mockResolvedValueOnce({
      overdue: [],
      toConfirm: [],
      unpaid: [],
      lost: [
        {
          patientId: MOTHER,
          enrollmentId: ENROLMENT,
          programId: 'cpn',
          programLabel: 'CPN',
          since: '2026-12-19T08:00:00Z',
          lastVisitAt: '2026-04-13T09:00:00Z',
        },
      ],
      epi: [],
      contacted: new Set<string>(),
    })
    renderPanel(sessionAs('Nurse'))
    const line = await screen.findByText(
      `CPN · ${fmt(S.worklist.lostLastVisit, { date: formatRecordedDay('2026-04-13T09:00:00Z') })}`,
    )
    expect(line).toBeInTheDocument()
    expect(screen.queryByText(new RegExp(formatRecordedDay('2026-12-19T08:00:00Z')))).toBeNull()
  })

  it('offers no recall where the facility sends none', async () => {
    renderPanel(sessionAs('Nurse'), false)
    // The witness: the lines are on screen, without their recall.
    expect(await screen.findByRole('heading', { name: S.worklist.lostTitle })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: S.worklist.immunizationTitle })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.worklist.recallSms })).toBeNull()
    expect(screen.queryByText(S.worklist.smsHint)).toBeNull()
  })

  it('texts every line of a section at once', async () => {
    loadWorklistData.mockResolvedValueOnce({
      overdue: [],
      toConfirm: [],
      unpaid: [],
      lost: [
        {
          patientId: MOTHER,
          enrollmentId: ENROLMENT,
          programId: 'cpn',
          programLabel: 'CPN',
          since: '2026-08-01',
        },
        {
          patientId: CHILD,
          enrollmentId: 'enrolment-2',
          programId: 'cpn',
          programLabel: 'CPN',
          since: '2026-08-02',
        },
      ],
      epi: [],
      contacted: new Set<string>(),
    })
    const asked = server({ [MOTHER]: 'planned', [CHILD]: 'planned' })
    renderPanel(sessionAs('Nurse'))

    fireEvent.click(await screen.findByRole('button', { name: fmt(S.worklist.recallAll, { n: 2 }) }))

    expect(await screen.findAllByText(S.worklist.recallSent)).toHaveLength(2)
    expect(asked).toEqual([
      {
        recalls: [
          { patientId: MOTHER, dueCode: `cpn:${ENROLMENT}` },
          { patientId: CHILD, dueCode: 'cpn:enrolment-2' },
        ],
      },
    ])
  })
})

describe('whom to call for a child behind on vaccinations', () => {
  const ctx = { siteId: 's1', deviceId: 'd1', userId: 'u1', role: 'ItAdmin' as const }
  const born = (birthDate: string) => ({
    birthDate,
    birthDatePrecision: 'day' as const,
    birthDateEstimated: false,
    gender: 'female' as const,
  })

  /** The line of a child without a number, whose mother is `mother`. */
  async function lineOfChild(mother: { deceasedBoolean?: boolean; phone?: string }) {
    const { id: motherId } = await rt.repos.patients.create(
      { ...born('1998-01-01'), family: 'Kanté', given: ['Hawa'], ...mother },
      ctx,
    )
    const child = await rt.repos.patients.create(
      { ...born('2026-01-01'), family: 'Doumbia', given: ['Awa'], motherId },
      ctx,
    )
    const data = await loadWorklistData()
    loadWorklistData.mockResolvedValue({
      ...data,
      lost: [],
      epi: [{ ...data.epi[0], patientId: child.id }],
    })
    renderPanel(sessionAs('Nurse'))
    return (await screen.findByRole('button', { name: 'Doumbia Awa' })).closest('li')
  }

  it("gives the mother's number when the child has none", async () => {
    expect(await lineOfChild({ phone: '00 43 21 09' })).toHaveTextContent(
      fmt(S.patient.motherPhone, { name: 'Kanté Hawa', phone: '00 43 21 09' }),
    )
  })

  it('never sends to the number of a mother who died', async () => {
    const line = await lineOfChild({ phone: '00 43 21 09', deceasedBoolean: true })

    expect(line).toHaveTextContent(S.patient.noPhone)
    expect(line).not.toHaveTextContent('Kanté')
  })
})
