// @vitest-environment jsdom
/**
 * Pins visit lifecycle on screen: save keeps it open; finish/cancel are read-only; required errors
 * wait until finish is attempted. Real form and store; noisy child panels are mocked.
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
import { cancelEncounter, finishEncounter, recordObservation, startEncounter } from '@/repo/clinical'
import { findFormResponse } from '@/repo/formResponse'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, User } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { S } from '@/i18n'
import { VisitForm } from './VisitForm'

vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'ItAdmin' }

/** Required motive + optional plan — enough to exercise finish validation. */
const FORM: FormDefinition = {
  code: 'test-general',
  version: '1.0.0',
  title: 'Consultation générale',
  items: [
    {
      linkId: 'g',
      type: 'group',
      text: 'Anamnèse',
      items: [
        {
          linkId: 'motif-consultation',
          type: 'field',
          conceptCode: 'motif-consultation',
          required: true,
        },
        { linkId: 'conduite-a-tenir', type: 'field', conceptCode: 'conduite-a-tenir' },
      ],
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
  dbName = `test-visitform-lifecycle-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: '2026-10-01T08:00:00.000Z',
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  patient = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Modibo'],
      gender: 'male',
      birthDate: '1980-06-30',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  encounter = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
    ctx,
  )
  rt = { db, repos } as unknown as AppRuntime
  const user = { id: 'user-1', kind: 'User', name: 'Dr Amadou', username: 'amadou', role: 'ItAdmin' }
  session = { user: user as unknown as User, ctx } satisfies Session
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

function visibleRequiredErrors(): HTMLElement[] {
  return screen.queryAllByText(S.encounter.fieldRequired)
}

function renderVisit(visit: Encounter, onDone = vi.fn()) {
  render(
    <VisitForm
      rt={rt}
      session={session}
      patient={patient}
      encounter={visit}
      formDef={FORM}
      programId="general-medicine"
      onBack={() => {}}
      onDone={onDone}
    />,
  )
  return { onDone }
}

describe('VisitForm — a visit in progress', () => {
  it('opens without a single "Champ obligatoire": errors wait for an attempt to finish', async () => {
    const { onDone } = renderVisit(encounter)
    await screen.findByRole('textbox', { name: /Motif de consultation/ })
    const finish = screen.getByRole('button', { name: S.encounter.finish })
    expect(visibleRequiredErrors()).toEqual([])
    expect(screen.queryByText(/champ\(s\) obligatoire\(s\)/)).toBeNull()
    expect(finish).toBeEnabled()

    fireEvent.click(finish)
    await waitFor(() => expect(visibleRequiredErrors()).toHaveLength(1))
    expect(screen.getByText('1 champ(s) obligatoire(s) à compléter')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    expect((await repos.encounters.get(encounter.id))?.status).toBe('in-progress')
  })

  it('"Enregistrer" records the visit and stays on it, still open', async () => {
    const { onDone } = renderVisit(encounter)
    fireEvent.change(await screen.findByRole('textbox', { name: /Motif de consultation/ }), {
      target: { value: 'Contrôle HTA' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))

    expect(
      await screen.findByText(/Consultation enregistrée à .* Elle reste ouverte/),
    ).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: S.encounter.finish })).toBeEnabled()
    const response = await findFormResponse(db, repos, encounter.id, FORM.code)
    expect(response?.status).toBe('in-progress')
    expect(response?.answers).toEqual({ 'motif-consultation': 'Contrôle HTA' })
    expect((await repos.encounters.get(encounter.id))?.status).toBe('in-progress')
  })
})

describe('VisitForm — a closed visit is a record, not a form', () => {
  async function recorded(conceptCode: string, value: string) {
    await recordObservation(
      db,
      repos,
      {
        encounterId: encounter.id,
        patientId: patient.id,
        conceptCode,
        value,
        effectiveDateTime: '2026-10-14',
      },
      ctx,
    )
  }

  it('a finished visit shows what was recorded, read-only, with no way to finish or cancel it', async () => {
    // Closed visit with observations only (no stored form response) must still render the chart.
    await recorded('motif-consultation', 'Fièvre depuis 3 jours')
    await recorded('diagnostic-general', 'PALUDISME')
    const finished = await finishEncounter(db, repos, encounter.id, '2026-10-14T11:00:00.000Z', ctx)
    renderVisit(finished)

    expect(await screen.findByText('Fièvre depuis 3 jours')).toBeInTheDocument()
    expect(screen.getByText('Paludisme')).toBeInTheDocument()
    expect(screen.getByText(/Consultation terminée le 14 oct\. 2026/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.encounter.finish })).toBeNull()
    expect(screen.queryByRole('button', { name: S.encounter.cancel })).toBeNull()
    expect(screen.queryByRole('button', { name: S.common.save })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(visibleRequiredErrors()).toEqual([])
  })

  it('a cancelled visit says so and offers nothing to change', async () => {
    await recorded('motif-consultation', 'Toux')
    const cancelled = await cancelEncounter(db, repos, encounter.id, ctx)
    renderVisit(cancelled)

    expect(await screen.findByText('Toux')).toBeInTheDocument()
    expect(screen.getByText(S.encounter.closedCancelled)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.encounter.finish })).toBeNull()
    expect(screen.queryByRole('button', { name: S.encounter.cancel })).toBeNull()
  })
})
