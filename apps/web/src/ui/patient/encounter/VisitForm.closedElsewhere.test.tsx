// @vitest-environment jsdom
/**
 * A colleague finishes or cancels the visit while this form is still open: the screen must lock
 * to the closed summary and refuse further writes (STATE open 0.f leftover after #175).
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
import { cancelEncounter, encounterObservations, finishEncounter, startEncounter } from '@/repo/clinical'
import { EncounterClosedError, saveFilledForm } from '@/repo/formResponse'
import { answeredConcepts, enteredAnswers, evaluateForm } from '@/forms/engine'
import { derivationProvenance } from '@/clinical/derivation'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, User } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { SYNC_APPLIED_EVENT } from '@/sync/syncApplied'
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
      onChange={(e) => onChange('poids', e.target.value === '' ? undefined : Number(e.target.value))}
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
  code: 'test-visit-closed',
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
  dbName = `test-visitform-closed-${dbCounter++}`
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
      family: 'Traore',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1988-06-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  encounter = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Médecine générale', at: '2026-05-01' },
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

const colleague: WriteContext = { ...ctx, deviceId: 'device-2', userId: 'user-2' }

describe('VisitForm — visit closed elsewhere while the form is open', () => {
  it('locks to the summary when a colleague finishes, and a save writes nothing', async () => {
    renderForm()
    await screen.findByLabelText('poids')
    fireEvent.change(screen.getByLabelText('poids'), { target: { value: '70' } })

    await finishEncounter(db, repos, encounter.id, '2026-05-01T10:00:00', colleague)
    window.dispatchEvent(new Event(SYNC_APPLIED_EVENT))

    expect(await screen.findByText(S.encounter.closedElsewhere)).toBeInTheDocument()
    expect(screen.getByText(S.encounter.closedTitle)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.common.save })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('poids')).not.toBeInTheDocument()

    const obs = await encounterObservations(db, repos, encounter.id)
    expect(obs).toEqual([])
  })

  it('locks the same way when the visit is cancelled elsewhere', async () => {
    renderForm()
    await screen.findByLabelText('poids')

    await cancelEncounter(db, repos, encounter.id, colleague)
    window.dispatchEvent(new Event(SYNC_APPLIED_EVENT))

    expect(await screen.findByText(S.encounter.closedElsewhere)).toBeInTheDocument()
    expect(screen.getByText(S.encounter.closedCancelled)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.common.save })).not.toBeInTheDocument()
  })

  it('refuses saveFilledForm once the encounter is finished (repo fail-closed)', async () => {
    await finishEncounter(db, repos, encounter.id, '2026-05-01T10:00:00', colleague)
    const state = evaluateForm(FORM, { poids: 71 }, { today: '2026-05-01' })
    await expect(
      saveFilledForm(
        db,
        repos,
        {
          formDef: FORM,
          patientId: patient.id,
          encounterId: encounter.id,
          answers: enteredAnswers(FORM, state),
          answered: answeredConcepts(FORM, state),
          effectiveDateTime: '2026-05-01',
          derivationProvenance,
          status: 'in-progress',
        },
        ctx,
      ),
    ).rejects.toBeInstanceOf(EncounterClosedError)

    expect(await encounterObservations(db, repos, encounter.id)).toEqual([])
  })

  it('on Save after a local finish without sync, still locks and writes nothing', async () => {
    renderForm()
    await screen.findByLabelText('poids')
    fireEvent.change(screen.getByLabelText('poids'), { target: { value: '68' } })

    await finishEncounter(db, repos, encounter.id, '2026-05-01T11:00:00', colleague)
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))

    expect(await screen.findByText(S.encounter.closedElsewhere)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: S.common.save })).not.toBeInTheDocument(),
    )
    expect(await encounterObservations(db, repos, encounter.id)).toEqual([])
  })
})
