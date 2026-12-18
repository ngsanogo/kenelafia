// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { S } from '@/i18n'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import { PatientDetail } from './PatientDetail'

/** Summary order: allergies → problems → treatments → last visit → measures → programmes. */
const dbName = `kenelafia-patientdetail-order-${Date.now()}`
let rt: AppRuntime
let session: Session
let patient: Patient
let site: SiteSingleton

beforeAll(async () => {
  rt = await createRuntime(dbName)
  const password = 'SecurePass2024!'
  const enrolled = await enroll(rt, {
    siteName: 'Cabinet',
    codePrefix: 'CAB',
    userName: 'Dr Amadou',
    username: 'amadou',
    role: 'Physician',
    password,
  })
  const auth = await authenticate(rt, enrolled.site, 'amadou', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: enrolled.user.role } })
  session = auth.session
  site = enrolled.site
  patient = await rt.repos.patients.create(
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
})

afterAll(async () => {
  cleanup()
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('PatientDetail — the summary tab’s order', () => {
  it('allergies, problems, treatments, last visit, then the measures and the programmes', async () => {
    render(
      <PatientDetail
        rt={rt}
        session={session}
        site={site}
        patientId={patient.id}
        onEdit={() => {}}
        onBack={() => {}}
        onOpenPatient={() => {}}
        onStartAppointment={() => {}}
        onStartProgram={() => {}}
        onOpenEncounter={() => {}}
        clinical={() => <h2>Programmes et spécialités</h2>}
      />,
    )
    const order = [
      await screen.findByRole('heading', { name: S.allergy.panelTitle }),
      await screen.findByRole('heading', { name: S.summary.problemsTitle }),
      await screen.findByRole('heading', { name: S.summary.treatmentsTitle }),
      await screen.findByRole('heading', { name: S.summary.lastVisitTitle }),
      await screen.findByRole('heading', { name: S.summary.title }),
      await screen.findByRole('heading', { name: 'Programmes et spécialités' }),
    ]
    for (let i = 1; i < order.length; i++) {
      // DOCUMENT_POSITION_FOLLOWING: each heading comes after the one before it.
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    }
  })
})
