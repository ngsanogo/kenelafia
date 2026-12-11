// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { listPatientMedicationStatements } from '@/repo/medicationStatements'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { ExternalTreatments } from './ExternalTreatments'

/** Treatments taken outside our prescriptions, under a physician read guard and a real seal. */
let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-external-treatments-${counter++}`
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
  return { rt, session: auth.session, patient }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('ExternalTreatments', () => {
  it('records one picked from the catalogue, shows its source, and takes it off when stopped', async () => {
    const { rt, session, patient } = await setup()
    render(<ExternalTreatments rt={rt} session={session} patientId={patient.id} />)
    expect(await screen.findByText(S.summary.externalNone)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.summary.externalAdd }))
    fireEvent.change(screen.getByLabelText(S.summary.externalName), {
      target: { value: 'ibupro' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Ibuprofène comprimé 400 mg/ }))
    expect(screen.getByText(S.summary.externalRecognised)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(S.summary.externalSource), {
      target: { value: 'other-prescriber' },
    })
    fireEvent.change(screen.getByLabelText(S.summary.externalSourceDetail), {
      target: { value: 'Clinique B' },
    })
    fireEvent.change(screen.getByLabelText(S.summary.externalDosage), {
      target: { value: '1 comprimé le soir' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))

    const list = await screen.findByRole('list', { name: S.summary.externalTitle })
    expect(within(list).getByText('Ibuprofène comprimé 400 mg')).toBeInTheDocument()
    expect(within(list).getByText(/Autre prescripteur · Clinique B/)).toBeInTheDocument()
    const [stored] = await listPatientMedicationStatements(rt.db, rt.repos, patient.id)
    expect(stored).toMatchObject({ code: 'IBUP-400', source: 'other-prescriber', status: 'active' })

    fireEvent.click(
      within(list).getByRole('button', {
        name: 'Ne prend plus Ibuprofène comprimé 400 mg',
      }),
    )
    expect(await screen.findByText(S.summary.externalNone)).toBeInTheDocument()
    const [closed] = await listPatientMedicationStatements(rt.db, rt.repos, patient.id)
    expect(closed?.status).toBe('stopped')
  })

  it('keeps a free name, says the checks will not see it, and refuses it twice', async () => {
    const { rt, session, patient } = await setup()
    render(<ExternalTreatments rt={rt} session={session} patientId={patient.id} />)
    for (let i = 0; i < 2; i++) {
      fireEvent.click(await screen.findByRole('button', { name: S.summary.externalAdd }))
      expect(screen.getByText(S.summary.externalCatalogHint)).toBeInTheDocument()
      fireEvent.change(screen.getByLabelText(S.summary.externalName), {
        target: { value: 'Tisane de kinkéliba' },
      })
      fireEvent.change(screen.getByLabelText(S.summary.externalSource), {
        target: { value: 'traditional' },
      })
      fireEvent.click(screen.getByRole('button', { name: S.common.save }))
      if (i === 0) await screen.findByRole('list', { name: S.summary.externalTitle })
    }
    expect(await screen.findByText(S.summary.externalAlreadyActive)).toBeInTheDocument()
    expect(await listPatientMedicationStatements(rt.db, rt.repos, patient.id)).toHaveLength(1)
  })
})
