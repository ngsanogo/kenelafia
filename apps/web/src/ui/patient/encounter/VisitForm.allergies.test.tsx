// @vitest-environment jsdom
/** Free-text allergy in a visit can be curated into the list prescribing checks. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { startEncounter } from '@/repo/clinical'
import { listActivePatientAllergies } from '@/repo/allergies'
import { checkPrescriptionSafety } from '@kenelafia/domain/prescriptionSafety'
import { MEDICATION_CATALOG } from '@kenelafia/domain/prescriptionCatalog'
import { lineFromCatalog, toMedicationLine } from '@/ui/screens/prescriptionForm'
import type { Encounter, Patient } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { S } from '@/i18n'
import { VisitForm } from './VisitForm'

vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const FORM: FormDefinition = {
  code: 'test-allergies',
  version: '1.0.0',
  title: 'Consultation générale',
  items: [
    {
      linkId: 'g',
      type: 'group',
      text: 'Anamnèse',
      items: [{ linkId: 'allergies-connues', type: 'field', conceptCode: 'allergies-connues' }],
    },
  ],
}

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{
  rt: AppRuntime
  session: Session
  patient: Patient
  visit: Encounter
}> {
  const dbName = `kenelafia-visit-allergies-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openRuntimes.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'Cabinet',
    codePrefix: 'CAB',
    userName: 'Dr Amadou',
    username: 'amadou',
    role: 'Physician',
    password,
  })
  const auth = await authenticate(rt, site, 'amadou', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patient = await rt.repos.patients.create(
    {
      family: 'Traoré',
      given: ['Modibo'],
      gender: 'male',
      birthDate: '1980-06-30',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    auth.session.ctx,
  )
  const visit = await startEncounter(
    rt.db,
    rt.repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
    auth.session.ctx,
  )
  return { rt, session: auth.session, patient, visit }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

const amoxicillin = () => {
  const item = MEDICATION_CATALOG.find((m) => m.code === 'AMOX-500')
  if (!item) throw new Error('amoxicillin missing from the catalogue')
  return toMedicationLine({ ...lineFromCatalog(item), dosage: '1 cp x3' }) as never
}

describe('VisitForm — allergies typed in a visit reach the list prescribing checks', () => {
  it('free text alone is flagged as unchecked, and one press opens the list on it', async () => {
    const { rt, session, patient, visit } = await setup()
    render(
      <VisitForm
        rt={rt}
        session={session}
        patient={patient}
        encounter={visit}
        formDef={FORM}
        programId="general-medicine"
        onBack={() => {}}
        onDone={() => {}}
      />,
    )
    expect(await screen.findByText(S.allergy.panelTitle)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: /Allergies connues/ }), {
      target: { value: 'Pénicilline (urticaire)' },
    })
    expect(await screen.findByText(S.allergy.freeTextNotChecked)).toBeInTheDocument()
    expect(
      checkPrescriptionSafety(
        [amoxicillin()],
        await listActivePatientAllergies(rt.db, rt.repos, patient.id),
      ),
    ).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: S.allergy.recordFromFreeText }))
    expect(screen.getByRole('searchbox')).toHaveValue('Pénicilline')
    fireEvent.click(screen.getByRole('button', { name: 'Pénicilline' }))
    fireEvent.click(screen.getByRole('button', { name: S.allergy.saveBtn }))

    const table = await screen.findByRole('table', { name: S.allergy.panelTitle })
    expect(within(table).getByText('Pénicilline')).toBeInTheDocument()
    await vi.waitFor(() => expect(screen.queryByText(S.allergy.freeTextNotChecked)).toBeNull())
    const listed = await listActivePatientAllergies(rt.db, rt.repos, patient.id)
    expect(listed.map((a) => [a.allergenCode, a.encounterId])).toEqual([['PENICILLINE', visit.id]])
    expect(checkPrescriptionSafety([amoxicillin()], listed).map((f) => f.kind)).toEqual([
      'allergy-class',
    ])
    // The band above the visit says it at once: it is what the prescriber keeps in view.
    const band = screen.getByRole('region', { name: S.patient.identityBand })
    expect(await within(band).findByText('Pénicilline')).toBeInTheDocument()
    expect(within(band).getByText(S.patient.flagAllergy)).toBeInTheDocument()
    // Wait for draft save before teardown closes the DB.
    await screen.findByText(/Brouillon enregistré/)
  })
})
