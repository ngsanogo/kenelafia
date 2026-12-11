// @vitest-environment jsdom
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
import { startEncounter } from '@/repo/clinical'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, User } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { S, fmt } from '@/i18n'
import { VisitForm } from './VisitForm'

/**
 * VisitForm is the hottest clinical write surface; this file exercises the form's own
 * orchestration: which write it issues (in-progress vs completed), that a completed visit runs the
 * follow-up, and that a failed write is surfaced fail-closed — `onDone` is never called on a throw,
 * so a lost save can never look like a successful one.
 *
 * The two writes are mocked so the assertion is on what VisitForm asks for, not on persistence
 * (that is formResponse.test.ts's job). The rt-bound and content-bound children are stubbed to null:
 * they carry their own tests, and here they would only add async noise around the toolbar.
 *
 * Oracle by sabotage:
 *   - flip `status: finish ? 'completed' : 'in-progress'` in persist() → the two success tests go red.
 *   - drop the `catch` in persist() (let the throw escape) → "surfaces the error / does not signal
 *     done" goes red: no saveError span, and `onDone` is reached.
 */

vi.mock('@/forms/FormRenderer', () => ({ FormRenderer: () => null }))
vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

// The persistence collaborators: assert the call VisitForm makes, and drive the failure branch.
const saveFilledForm = vi.hoisted(() => vi.fn())
const finishEncounterWithFollowUp = vi.hoisted(() => vi.fn())
vi.mock('@/repo/formResponse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/formResponse')>()),
  saveFilledForm,
}))
vi.mock('@/repo/encounterWorkflow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/encounterWorkflow')>()),
  finishEncounterWithFollowUp,
}))

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

/** A minimal, content-pack-free form: one non-required field, so Finish is never error-disabled. */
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
  saveFilledForm.mockReset()
  finishEncounterWithFollowUp.mockReset()
  dbName = `test-visitform-${dbCounter++}`
  db = openDb(dbName)
  // WITH a DEK, exactly like production: an unkeyed repository writes in the CLEAR and every sealed
  // read passes for the wrong reason (repo/sealedByDefault.test.ts).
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
    passwordHash: { salt: 'x', hash: 'y', iterations: 1 },
  } as unknown as User
  session = { user, ctx } satisfies Session
})

afterEach(async () => {
  cleanup()
  vi.clearAllMocks()
  db.close()
  await Dexie.delete(dbName)
})

function renderForm(onDone = vi.fn(), onBack = vi.fn()) {
  render(
    <VisitForm
      rt={rt}
      session={session}
      patient={patient}
      encounter={encounter}
      formDef={FORM}
      programId="general-medicine"
      onBack={onBack}
      onDone={onDone}
    />,
  )
  return { onDone, onBack }
}

describe('VisitForm — persist / finish / fail-closed', () => {
  it('shows a form skeleton while previous answers are still being read', async () => {
    renderForm()
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument(),
    )
  })

  it('saves the visit as in-progress and keeps the clinician on it when Save succeeds', async () => {
    saveFilledForm.mockResolvedValue(undefined)
    const { onDone } = renderForm()

    fireEvent.click(await screen.findByRole('button', { name: S.common.save }))

    await waitFor(() => expect(saveFilledForm).toHaveBeenCalledTimes(1))
    const payload = saveFilledForm.mock.calls[0][2]
    expect(payload.status).toBe('in-progress')
    expect(payload.patientId).toBe(patient.id)
    expect(payload.encounterId).toBe(encounter.id)
    // Saved and still open: the screen says so, and the visit is not left.
    expect(
      await screen.findByText(/Consultation enregistrée à .* Elle reste ouverte/),
    ).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    // Saving without finishing must NOT close the visit.
    expect(finishEncounterWithFollowUp).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: S.encounter.finish })).toBeEnabled()
  })

  it('saves as completed, runs the follow-up on the same encounter, and signals done when Finish succeeds', async () => {
    saveFilledForm.mockResolvedValue(undefined)
    finishEncounterWithFollowUp.mockResolvedValue(undefined)
    const { onDone } = renderForm()

    fireEvent.click(await screen.findByRole('button', { name: S.encounter.finish }))

    await waitFor(() => expect(saveFilledForm).toHaveBeenCalledTimes(1))
    expect(saveFilledForm.mock.calls[0][2].status).toBe('completed')
    await waitFor(() => expect(finishEncounterWithFollowUp).toHaveBeenCalledTimes(1))
    expect(finishEncounterWithFollowUp.mock.calls[0][2]).toBe(encounter.id)
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('surfaces the error and does NOT signal done when the write fails (fail-closed)', async () => {
    saveFilledForm.mockRejectedValue(
      Object.assign(new Error('sealed'), { code: 'SEALED_RECORD_LOCKED' }),
    )
    const { onDone } = renderForm()

    fireEvent.click(await screen.findByRole('button', { name: S.common.save }))

    await waitFor(() => expect(saveFilledForm).toHaveBeenCalledTimes(1))
    // The coded error is mapped through userFacingError and shown in the toolbar…
    await screen.findByText(fmt(S.encounter.saveError, { msg: S.errors.sealedRecordLocked }))
    // …a failed save is never reported as done…
    expect(onDone).not.toHaveBeenCalled()
    // …and the clinician can retry (the button is released).
    expect(screen.getByRole('button', { name: S.common.save })).not.toBeDisabled()
  })
})
