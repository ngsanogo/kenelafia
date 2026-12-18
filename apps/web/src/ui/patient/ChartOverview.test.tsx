// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { finishEncounter, recordObservation, startEncounter } from '@/repo/clinical'
import { cancelPrescription, prescribe } from '@/repo/prescriptions'
import { listActiveProblems } from '@/repo/patientProblems'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { ChartOverview } from './ChartOverview'

/** Summary head under a physician read guard: problems, treatments, last finished visit. */
let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-chart-overview-${counter++}`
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

async function finishedVisit(
  rt: AppRuntime,
  session: Session,
  patient: Patient,
  at: string,
  facts: Record<string, string>,
) {
  const visit = await startEncounter(
    rt.db,
    rt.repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at },
    session.ctx,
  )
  for (const [conceptCode, value] of Object.entries(facts)) {
    await recordObservation(
      rt.db,
      rt.repos,
      { encounterId: visit.id, patientId: patient.id, conceptCode, value, effectiveDateTime: at },
      session.ctx,
    )
  }
  return finishEncounter(rt.db, rt.repos, visit.id, `${at}T11:00:00.000Z`, session.ctx)
}

describe('ChartOverview — problems, treatments, last visit', () => {
  it('a hypertension coded at a visit is one press from the active problems', async () => {
    const { rt, session, patient } = await setup()
    await finishedVisit(rt, session, patient, '2026-10-06', { 'diagnostic-general': 'HTA-ESSENTIELLE' })
    render(<ChartOverview rt={rt} session={session} patient={patient} />)

    expect(await screen.findByText(S.summary.problemsNone)).toBeInTheDocument()
    const recorded = screen.getByRole('list', { name: S.summary.recordedTitle })
    expect(within(recorded).getByText(/Hypertension/)).toBeInTheDocument()
    fireEvent.click(within(recorded).getByRole('button', { name: /Ajouter aux problèmes actifs/ }))

    const active = await screen.findByRole('list', { name: S.summary.problemsTitle })
    expect(within(active).getByText(/Hypertension/)).toBeInTheDocument()
    // No coding pack: the problem reads by its label alone, with no ICD-10 suffix.
    expect(within(active).queryByText(/ · /)).toBeNull()
    expect(screen.queryByRole('list', { name: S.summary.recordedTitle })).toBeNull()
    expect((await listActiveProblems(rt.db, rt.repos, patient.id)).map((p) => p.code)).toEqual([
      'HTA-ESSENTIELLE',
    ])
  })

  it('lists current treatments only — not a cancelled prescription', async () => {
    const { rt, session, patient } = await setup()
    await prescribe(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        lines: [{ code: 'AMLO-5', label: 'Amlodipine comprimé 5 mg', dosage: '1 cp le matin' }],
      },
      session.ctx,
    )
    const stopped = await prescribe(
      rt.db,
      rt.repos,
      { patientId: patient.id, lines: [{ label: 'Paracétamol comprimé 500 mg', dosage: '1 cp x3' }] },
      session.ctx,
    )
    await cancelPrescription(rt.db, rt.repos, stopped.id, session.ctx)
    render(<ChartOverview rt={rt} session={session} patient={patient} />)

    const list = await screen.findByRole('list', { name: S.summary.treatmentsTitle })
    expect(within(list).getByText('Amlodipine comprimé 5 mg')).toBeInTheDocument()
    expect(within(list).getByText(/1 cp le matin/)).toBeInTheDocument()
    expect(within(list).queryByText(/Paracétamol/)).toBeNull()
  })

  it('names a medication renewed while it runs once, with how many prescriptions carry it', async () => {
    const { rt, session, patient } = await setup()
    const amoxicillin = { label: 'Amoxicilline gélule 500 mg', dosage: '1 gél x3 pendant 7 jours' }
    for (let i = 0; i < 3; i++) {
      await prescribe(rt.db, rt.repos, { patientId: patient.id, lines: [amoxicillin] }, session.ctx)
    }
    render(<ChartOverview rt={rt} session={session} patient={patient} />)

    const list = await screen.findByRole('list', { name: S.summary.treatmentsTitle })
    expect(within(list).getAllByText(amoxicillin.label)).toHaveLength(1)
    expect(within(list).getByText(/^sur 3 ordonnances en cours/)).toBeInTheDocument()
  })

  it('names the last finished visit: date, type, clinician, motive, conclusion and plan', async () => {
    const { rt, session, patient } = await setup()
    await finishedVisit(rt, session, patient, '2026-09-01', { 'motif-consultation': 'Ancienne visite' })
    await finishedVisit(rt, session, patient, '2026-10-06', {
      'motif-consultation': 'Contrôle HTA',
      'diagnostic-general': 'PALUDISME',
      'conduite-a-tenir': 'ACT 3 jours',
    })
    // Still in progress: not "the last visit" yet.
    await startEncounter(
      rt.db,
      rt.repos,
      { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
      session.ctx,
    )
    render(<ChartOverview rt={rt} session={session} patient={patient} />)

    expect(
      await screen.findByText('6 oct. 2026 · Consultation générale · Dr Amadou'),
    ).toBeInTheDocument()
    expect(screen.getByText('Contrôle HTA')).toBeInTheDocument()
    expect(screen.getByText(S.summary.lastVisitConclusion).nextElementSibling).toHaveTextContent(
      /^Paludisme$/,
    )
    expect(screen.getByText('ACT 3 jours')).toBeInTheDocument()
    expect(screen.queryByText('Ancienne visite')).toBeNull()
  })
})
