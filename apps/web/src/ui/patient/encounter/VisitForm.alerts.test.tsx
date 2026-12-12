// @vitest-environment jsdom
/**
 * Antenatal alerts only when a pregnancy is open. Form renderer stubbed to BP inputs; alert engine
 * is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { startEncounter } from '@/repo/clinical'
import { openPregnancy } from '@/repo/pregnancy'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, User } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { S } from '@/i18n'
import { VisitForm } from './VisitForm'

vi.mock('@/forms/FormRenderer', () => ({
  FormRenderer: ({ onChange }: { onChange: (linkId: string, value: unknown) => void }) => (
    <>
      <input aria-label="pas" onChange={(e) => onChange('ta-systolique', Number(e.target.value))} />
      <input aria-label="pad" onChange={(e) => onChange('ta-diastolique', Number(e.target.value))} />
    </>
  ),
}))
vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'ItAdmin' }

const FORM: FormDefinition = {
  code: 'test-visit',
  version: '1.0.0',
  title: 'Test visit',
  items: [
    {
      linkId: 'sec',
      type: 'group',
      text: 'Constantes',
      items: [
        { linkId: 'ta-systolique', type: 'field', conceptCode: 'ta-systolique' },
        { linkId: 'ta-diastolique', type: 'field', conceptCode: 'ta-diastolique' },
      ],
    },
  ],
}

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let rt: AppRuntime
let session: Session

beforeEach(async () => {
  dbName = `test-visitform-alerts-${dbCounter++}`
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
  rt = { db, repos } as unknown as AppRuntime
  const user = { id: 'user-1', kind: 'User', name: 'Dr Awa', username: 'dawa', role: 'ItAdmin' }
  session = { user: user as unknown as User, ctx } satisfies Session
})

afterEach(async () => {
  vi.unstubAllEnvs()
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

async function generalVisitOf(
  gender: Patient['gender'],
): Promise<{ patient: Patient; encounter: Encounter }> {
  const patient = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Modibo'],
      gender,
      birthDate: '1980-06-30',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  const encounter = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Médecine générale', at: '2026-10-14' },
    ctx,
  )
  return { patient, encounter }
}

function renderVisit(patient: Patient, encounter: Encounter) {
  render(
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

async function typeBloodPressure(sys: number, dia: number) {
  fireEvent.change(await screen.findByLabelText('pas'), { target: { value: String(sys) } })
  fireEvent.change(screen.getByLabelText('pad'), { target: { value: String(dia) } })
  // Wait for draft save before teardown closes the DB.
  await screen.findByText(/Brouillon enregistré/)
}

describe('VisitForm — antenatal alerts only in a pregnancy', () => {
  it('a man with 165/95 reads the general blood-pressure alert, no obstetric one', async () => {
    const { patient, encounter } = await generalVisitOf('male')
    renderVisit(patient, encounter)
    await typeBloodPressure(165, 95)
    expect(
      await screen.findByText('PAS ≥ 140 mmHg : tension artérielle élevée — HTA à confirmer'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/éclampsie|gravidique|Âge maternel/)).toBeNull()
  })

  it('a woman whose pregnancy is open on the chart reads the antenatal alerts at a general visit', async () => {
    const { patient, encounter } = await generalVisitOf('female')
    await openPregnancy(db, repos, patient.id, { lmp: '2026-05-01', lmpCertain: true }, ctx)
    renderVisit(patient, encounter)
    await typeBloodPressure(165, 95)
    expect(
      await screen.findByText('PAS ≥ 160 mmHg : HTA sévère — urgence (risque éclampsie)'),
    ).toBeInTheDocument()
    expect(screen.getByText(/Âge maternel 46 ans/)).toBeInTheDocument()
    expect(screen.queryByText(/tension artérielle élevée/)).toBeNull()
  })

  it('records the pressure and does not interpret it when this build hides decision support', async () => {
    vi.stubEnv('VITE_DISABLE_CLINICAL_SAFETY', 'true')
    const { patient, encounter } = await generalVisitOf('male')
    renderVisit(patient, encounter)
    expect(await screen.findByText(S.encounter.decisionSupportOff)).toBeInTheDocument()
    await typeBloodPressure(165, 95)
    expect(screen.queryByText(/tension artérielle élevée|éclampsie/)).toBeNull()
  })
})
