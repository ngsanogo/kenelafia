// @vitest-environment jsdom
/**
 * A measure the form could not read is in no answer: a save that went on would finish the visit
 * without it, while it is still written on the screen. The renderer is the real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { encounterObservations, startEncounter } from '@/repo/clinical'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, User } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { VisitForm } from './VisitForm'

vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const FORM: FormDefinition = {
  code: 'test-visit',
  version: '1.0.0',
  title: 'Test visit',
  items: [
    {
      linkId: 'sec',
      type: 'group',
      text: 'Mesures',
      items: [{ linkId: 'poids', type: 'field', conceptCode: 'poids' }],
    },
  ],
}

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patient: Patient
let encounter: Encounter
let rt: AppRuntime
let session: Session

beforeEach(async () => {
  dbName = `test-visitform-measures-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  patient = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  encounter = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Médecine générale', at: '2026-04-01' },
    ctx,
  )
  rt = { db, repos } as unknown as AppRuntime
  const user = {
    id: 'user-1',
    kind: 'User',
    name: 'Dr Awa',
    username: 'dawa',
    role: 'ItAdmin',
  } as unknown as User
  session = { user, ctx } satisfies Session
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

function renderForm() {
  return render(
    <VisitForm
      rt={rt}
      session={session}
      patient={patient}
      encounter={encounter}
      formDef={FORM}
      programId="general-medicine"
      onBack={() => {}}
      onDone={() => {}}
    />,
  )
}

describe('VisitForm — a measure that cannot be read', () => {
  it('holds the save back until it is corrected, then records what was typed', async () => {
    renderForm()
    const weight = await screen.findByRole('textbox', { name: /Poids/ })
    fireEvent.change(weight, { target: { value: '63.500' } })
    fireEvent.blur(weight)
    expect(screen.getByText(S.common.numberUnread)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    expect(weight).toHaveFocus()
    expect(await encounterObservations(db, repos, encounter.id)).toEqual([])

    fireEvent.change(weight, { target: { value: '63.5' } })
    fireEvent.blur(weight)
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await waitFor(async () => {
      const recorded = await encounterObservations(db, repos, encounter.id)
      expect(recorded.map((o) => o.value)).toEqual([63.5])
    })
  })
})
