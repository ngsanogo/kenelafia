// @vitest-environment jsdom
/**
 * A consultation being typed survives a power cut, a closed tab or a flat battery.
 *
 * The form is real except its renderer, stubbed to one input so the test can type; persistence is
 * real (a sealed repository), because what is asserted is what reached the workstation's store.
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
import { findFormResponse } from '@/repo/formResponse'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, User } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { VisitForm } from './VisitForm'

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
  dbName = `test-visitform-draft-${dbCounter++}`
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

describe('VisitForm — the draft of a consultation being typed (CSL-03 / SA-01)', () => {
  it('keeps what is typed without any save, and says when', async () => {
    renderForm()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '63' } })
    await waitFor(async () => {
      const draft = await findFormResponse(db, repos, encounter.id, FORM.code)
      expect(draft?.answers).toEqual({ poids: 63 })
    })
    expect(await screen.findByText(/Brouillon enregistré sur ce poste à/)).toBeInTheDocument()
    // A draft is not a fact: nothing enters the record until the clinician saves.
    expect(await encounterObservations(db, repos, encounter.id)).toEqual([])
  })

  /** VisitForm's DRAFT_DELAY_MS: a write that lands sooner was not the pause's timer. */
  const DRAFT_DELAY_MS = 800

  /** Milliseconds until the draft holding `value` is in the store. */
  async function msUntilDraftHolds(value: number): Promise<number> {
    const started = Date.now()
    await waitFor(async () => {
      expect((await findFormResponse(db, repos, encounter.id, FORM.code))?.answers).toEqual({
        poids: value,
      })
    })
    return Date.now() - started
  }

  it('writes at once when the form is left, before the pause has elapsed', async () => {
    const view = renderForm()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '64' } })
    view.unmount()
    expect(await msUntilDraftHolds(64)).toBeLessThan(DRAFT_DELAY_MS)
  })

  it('writes at once when the page goes away — a closed tab, a phone put to sleep', async () => {
    renderForm()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '66' } })
    window.dispatchEvent(new Event('pagehide'))
    expect(await msUntilDraftHolds(66)).toBeLessThan(DRAFT_DELAY_MS)
  })

  it('reopens the consultation exactly where it was left', async () => {
    const first = renderForm()
    fireEvent.change(await screen.findByLabelText('poids'), { target: { value: '65' } })
    first.unmount()
    await waitFor(async () => {
      expect((await findFormResponse(db, repos, encounter.id, FORM.code))?.answers).toEqual({
        poids: 65,
      })
    })

    renderForm()
    await waitFor(() => expect(screen.getByLabelText('poids')).toHaveValue('65'))
    expect(screen.getByText(/Saisie reprise là où elle s’était arrêtée/)).toBeInTheDocument()
  })
})
