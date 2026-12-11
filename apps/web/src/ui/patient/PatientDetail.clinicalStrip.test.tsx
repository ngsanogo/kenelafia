// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { S } from '@/i18n'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import { recordCondition } from '@/repo/conditions'
import { PatientDetail } from './PatientDetail'

/**
 * Chart opens without starting a visit — the compact clinical line must still show curated active
 * problems. Sabotage: remove PatientClinicalContextLine from PatientDetail — the problem label
 * appears only after opening Dossier.
 */

const dbNames: string[] = []
let rt: AppRuntime
let session: Session
let patient: Patient
let site: SiteSingleton

beforeAll(async () => {
  const dbName = `kenelafia-patientdetail-strip-${Date.now()}`
  dbNames.push(dbName)
  rt = await createRuntime(dbName)
  const password = 'SecurePass2024!'
  const enrolled = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Docteur Traoré',
    username: 'docteur',
    role: 'Physician',
    password,
  })
  const auth = await authenticate(rt, enrolled.site, 'docteur', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: enrolled.user.role } })
  session = auth.session
  site = enrolled.site
  patient = await rt.repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1996-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    auth.session.ctx,
  )
  await recordCondition(
    rt.db,
    rt.repos,
    { patientId: patient.id, conceptCode: 'diagnostic-general', code: 'HTA-ESSENTIELLE' },
    auth.session.ctx,
  )
})

afterEach(async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  cleanup()
})

afterAll(async () => {
  rt.db.close()
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('PatientDetail clinical context line', () => {
  it('shows active problems in the identity band without opening Dossier', async () => {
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
        onOpenEncounter={() => {}}
      />,
    )
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    expect(screen.queryByText(S.patient.problemsTitle)).toBeNull()
    const band = screen.getByRole('region', { name: S.patient.identityBand })
    await waitFor(() => {
      expect(band).toHaveTextContent(/HTA essentielle|Hypertension/i)
    })
    // In the band itself: the summary tab below now has its own "active problems" heading.
    expect(within(band).getByText(S.patient.stripProblems)).toBeInTheDocument()
  })
})
