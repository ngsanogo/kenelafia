// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { listEncounters, startEncounter } from '@/repo/clinical'
import { openPregnancy } from '@/repo/pregnancy'
import { checkInAppointment, createAppointment } from '@/repo/appointments'
import { todayLocalIso } from '@/core/clock'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { EncounterScreen } from './EncounterScreen'

vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

/** "Démarrer" resumes today's open same-programme visit for this clinician (avoids a second). */
let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(
  gender: Patient['gender'],
): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-encounter-resume-${counter++}`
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
      family: 'Diallo',
      given: ['Awa'],
      gender,
      birthDate: '1996-01-01',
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

describe('EncounterScreen — an open visit is resumed, not duplicated', () => {
  it('a general consultation already open today reopens, and no second encounter is written', async () => {
    const { rt, session, patient } = await setup('male')
    const open = await startEncounter(
      rt.db,
      rt.repos,
      { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: todayLocalIso() },
      session.ctx,
    )
    render(
      <EncounterScreen
        rt={rt}
        session={session}
        patient={patient}
        programId="general-medicine"
        onBack={() => {}}
        onDone={() => {}}
      />,
    )
    expect(await screen.findByRole('button', { name: S.encounter.finish })).toBeInTheDocument()
    expect((await listEncounters(rt.db, rt.repos, patient.id)).map((e) => e.id)).toEqual([open.id])
  })

  it('an open CPN skips the rank screen and reopens the visit', async () => {
    const { rt, session, patient } = await setup('female')
    const pregnancy = await openPregnancy(
      rt.db,
      rt.repos,
      patient.id,
      { lmp: '2026-05-01', lmpCertain: true },
      session.ctx,
    )
    const open = await startEncounter(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        pregnancyId: pregnancy.id,
        typeCode: 'CPN2',
        typeLabel: 'CPN 2',
        at: todayLocalIso(),
      },
      session.ctx,
    )
    render(
      <EncounterScreen
        rt={rt}
        session={session}
        patient={patient}
        pregnancy={pregnancy}
        programId="cpn"
        onBack={() => {}}
        onDone={() => {}}
      />,
    )
    expect(await screen.findByRole('button', { name: S.encounter.finish })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: S.encounter.rank })).toBeNull()
    expect((await listEncounters(rt.db, rt.repos, patient.id)).map((e) => e.id)).toEqual([open.id])
  })

  it('puts the patient of the appointment in consultation as soon as the visit opens', async () => {
    const { rt, session, patient } = await setup('male')
    const appointment = await createAppointment(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        programId: 'general-medicine',
        scheduledStart: `${todayLocalIso()}T09:00:00`,
      },
      session.ctx,
    )
    await checkInAppointment(rt.db, rt.repos, appointment.id, session.ctx)

    render(
      <EncounterScreen
        rt={rt}
        session={session}
        patient={patient}
        programId="general-medicine"
        sourceAppointmentId={appointment.id}
        onBack={() => {}}
        onDone={() => {}}
      />,
    )
    expect(await screen.findByRole('button', { name: S.encounter.finish })).toBeInTheDocument()

    const [visit] = await listEncounters(rt.db, rt.repos, patient.id)
    await waitFor(async () =>
      expect(await rt.repos.appointments.get(appointment.id)).toMatchObject({
        status: 'checked-in',
        encounterId: visit?.id,
      }),
    )
  })
})
