// @vitest-environment jsdom
/**
 * The home list of overdue appointments: a past visit still open. A patient who never came may be marked absent;
 * one checked in has come, and is not. Who is overdue is the worklist's own computation
 * (`repo/worklist.test.ts`); here it hands two lines over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import type { Appointment } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S } from '@/i18n'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories } from '@/repo/repositories'

const loadWorklistData = vi.hoisted(() => vi.fn())
vi.mock('@/repo/worklist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/worklist')>()),
  loadWorklistData,
}))

import { WorklistPanel } from './WorklistPanel'

const desk = {
  user: { role: 'MedicalSecretary', id: 'u1', username: 'desk', name: 'Desk' },
  ctx: { role: 'MedicalSecretary', userId: 'u1', siteId: 's1', deviceId: 'd1' },
  permissionOverrides: undefined,
} as unknown as Session

function overdue(id: string, patientId: string, status: Appointment['status']): Appointment {
  return {
    id,
    kind: 'Appointment',
    patientId,
    programId: 'general-medicine',
    scheduledStart: '2026-10-14T08:00:00',
    status,
  } as Appointment
}

let counter = 0
let db: KenelafiaDB
let rt: AppRuntime

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T10:00:00'))
  db = openDb(`test-worklist-overdue-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  const repos = makeRepositories(db, keys)
  const ctx = { siteId: 's1', deviceId: 'd1', userId: 'u1', role: 'ItAdmin' as const }
  const base = { gender: 'female' as const, birthDate: '1990-01-01', birthDatePrecision: 'day' as const }
  const never = await repos.patients.create(
    { ...base, family: 'Traoré', given: ['Awa'], birthDateEstimated: false, phone: '00 11 22 33' },
    ctx,
  )
  const arrived = await repos.patients.create(
    { ...base, family: 'Diarra', given: ['Fanta'], birthDateEstimated: false },
    ctx,
  )
  rt = {
    db,
    repos,
    patientIndex: { remindersExcludedIds: () => new Set<string>(), all: () => [] },
  } as unknown as AppRuntime
  loadWorklistData.mockResolvedValue({
    overdue: [overdue('a-never', never.id, 'booked'), overdue('a-arrived', arrived.id, 'checked-in')],
    toConfirm: [],
    unpaid: [],
    lost: [],
    epi: [],
    contacted: new Set<string>(),
  })
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  db.close()
  await Dexie.delete(db.name)
})

describe('overdue appointments on the home worklist', () => {
  it('offers "mark absent" for the patient who never came, never for the one checked in', async () => {
    render(
      <WorklistPanel
        rt={rt}
        session={desk}
        agenda
        billing={false}
        recallsBySms={false}
        onOpenPatient={vi.fn()}
      />,
    )
    const neverRow = (await screen.findByText(/Traoré Awa/)).closest('li') as HTMLElement
    const arrivedRow = screen.getByText(/Diarra Fanta/).closest('li') as HTMLElement
    expect(within(neverRow).getByRole('button', { name: S.appointment.markNoShow })).toBeInTheDocument()
    // The line asks for a call: it gives the number, or says that there is none.
    expect(neverRow).toHaveTextContent('Féminin, 36 ans, 00 11 22 33')
    expect(arrivedRow).toHaveTextContent(`Féminin, 36 ans, ${S.patient.noPhone}`)
    expect(within(arrivedRow).queryByRole('button', { name: S.appointment.markNoShow })).toBeNull()
    // The arrived patient's line still shows, with its other acts.
    expect(
      within(arrivedRow).getByRole('button', { name: S.worklist.contactReached }),
    ).toBeInTheDocument()
  })
})
